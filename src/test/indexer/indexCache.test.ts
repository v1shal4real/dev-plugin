import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  INDEX_FILE_NAME,
  INDEX_FORMAT,
  IndexCache,
  SymbolExtractor,
  buildIndex,
  describeCacheUse,
  hashContent,
} from '../../indexer';
import type { BuildIndexOptions } from '../../indexer';
import type { CodeIndex } from '../../models';
import { DEFAULT_INDEX_SETTINGS } from '../../settings';
import { grammarsDir } from '../helpers/symbols';

/** Counts how often a file's text is actually parsed. */
class CountingExtractor extends SymbolExtractor {
  parsed: string[] = [];

  override extract(path: string, text: string) {
    this.parsed.push(path);
    return super.extract(path, text);
  }
}

const OPTIONS: BuildIndexOptions = { settings: DEFAULT_INDEX_SETTINGS, gitContext: false };

const source = (n: number) =>
  `export function handler${n}(input: string): string {\n  return input;\n}\n\nexport class Service${n} {\n  run(): void {}\n}\n`;

suite('Index cache', () => {
  let root: string;
  let storage: string;
  let folder: vscode.WorkspaceFolder;
  let extractor: CountingExtractor;

  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  /** A cache as a fresh window would open it: nothing in memory yet. */
  const reopen = (version = '1.0.0') => new IndexCache(vscode.Uri.file(storage), version);
  const build = (cache: IndexCache, options: Partial<BuildIndexOptions> = {}) =>
    buildIndex([folder], extractor, cache, { ...OPTIONS, ...options });

  setup(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-mapper-cache-repo-'));
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'task-mapper-cache-store-'));
    folder = { uri: vscode.Uri.file(root), name: 'repo', index: 0 };
    extractor = new CountingExtractor(grammarsDir());
  });

  teardown(() => {
    extractor.dispose();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(storage, { recursive: true, force: true });
  });

  test('the first run reads every file and saves the index to disk', async () => {
    write('src/a.ts', source(1));
    write('README.md', '# Repo\n');

    const result = await build(reopen());

    assert.strictEqual(result.fromCache, false);
    assert.strictEqual(result.index.version, 1);
    assert.strictEqual(result.index.complete, true);
    assert.deepStrictEqual(extractor.parsed, ['src/a.ts']);
    const a = result.index.files.find((file) => file.path === 'src/a.ts');
    assert.strictEqual(a?.contentHash, hashContent(new TextEncoder().encode(source(1))));
    assert.strictEqual(a?.sizeBytes, source(1).length);
    assert.deepStrictEqual(
      a?.symbols.map((s) => s.name),
      ['handler1', 'Service1', 'Service1.run'],
    );

    const saved = JSON.parse(fs.readFileSync(path.join(storage, INDEX_FILE_NAME), 'utf8'));
    assert.strictEqual(saved.format, INDEX_FORMAT);
    assert.deepStrictEqual(saved.index, result.index);
    assert.strictEqual(describeCacheUse(result), '');
  });

  test('a second run with no changes reads no file again and takes under 2 seconds', async function () {
    this.timeout(120_000);
    const count = 1000;
    for (let n = 0; n < count; n++) {
      write(`src/module${Math.floor(n / 50)}/file${n}.ts`, source(n));
    }
    const first = await build(reopen(), { gitContext: true });
    assert.strictEqual(extractor.parsed.length, count);

    extractor.parsed = [];
    const started = Date.now();
    const second = await build(reopen(), { gitContext: true });
    const elapsed = Date.now() - started;

    assert.ok(elapsed < 2000, `second run took ${elapsed} ms`);
    assert.deepStrictEqual(extractor.parsed, []);
    assert.strictEqual(second.fromCache, true);
    assert.strictEqual(second.changed, false);
    assert.strictEqual(second.symbols.reused, count);
    assert.strictEqual(second.index.version, first.index.version);
    assert.deepStrictEqual(second.index.files, first.index.files);
    assert.strictEqual(describeCacheUse(second), 'Nothing changed since the last index.');
  });

  test('only changed and new files are read again; deleted ones drop out', async () => {
    write('a.ts', source(1));
    write('b.ts', source(2));
    write('c.ts', source(3));
    await build(reopen());

    extractor.parsed = [];
    write('a.ts', 'export const renamed = 1;\n'); // changed
    write('d.ts', source(4)); // new
    fs.rmSync(path.join(root, 'c.ts')); // deleted
    write('b.ts', source(2)); // written again, same content: not read again
    const result = await build(reopen());

    assert.deepStrictEqual(extractor.parsed.sort(), ['a.ts', 'd.ts']);
    assert.strictEqual(result.symbols.reused, 1);
    assert.strictEqual(result.removed, 1);
    assert.strictEqual(result.index.version, 2);
    assert.deepStrictEqual(
      result.index.files.map((file) => [file.path, file.symbols.map((s) => s.name)]),
      [
        ['a.ts', ['renamed']],
        ['b.ts', ['handler2', 'Service2', 'Service2.run']],
        ['d.ts', ['handler4', 'Service4', 'Service4.run']],
      ],
    );
    assert.strictEqual(
      describeCacheUse(result),
      'Reused 1 unchanged file from the last index; read 2 new or changed, dropped 1 that is gone.',
    );
  });

  test('a corrupt, outdated or other-version cache is ignored and rebuilt', async () => {
    write('a.ts', source(1));
    const file = path.join(storage, INDEX_FILE_NAME);

    fs.writeFileSync(file, '{ not json');
    assert.strictEqual((await build(reopen())).fromCache, false);

    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...stored, format: INDEX_FORMAT + 1 }));
    assert.strictEqual(await reopen().load(), undefined);

    fs.writeFileSync(file, JSON.stringify(stored));
    assert.ok(await reopen('1.0.0').load());
    assert.strictEqual(await reopen('1.1.0').load(), undefined);

    fs.writeFileSync(file, JSON.stringify({ ...stored, index: { ...stored.index, files: [1] } }));
    assert.strictEqual(await reopen().load(), undefined);
  });

  test('commits are never carried over from the cache, they are read fresh', async () => {
    write('a.ts', source(1));
    const first = await build(reopen());
    const cache = reopen();
    const withCommits: CodeIndex = {
      ...first.index,
      files: first.index.files.map((f) => ({
        ...f,
        recentCommits: [{ message: 'old', date: '2026-01-01T00:00:00Z' }],
      })),
    };
    await cache.save(withCommits);

    const result = await build(cache);
    assert.strictEqual(result.symbols.reused, 1);
    assert.strictEqual(result.index.files[0].recentCommits, undefined);
    assert.strictEqual(result.changed, true);
  });

  test('a cancelled run is saved as incomplete and keeps files it had not reached', async () => {
    for (let n = 0; n < 6; n++) {
      write(`f${n}.ts`, source(n));
    }
    await build(reopen());
    for (let n = 0; n < 6; n++) {
      write(`f${n}.ts`, `export const v${n} = ${n};\n`); // every file changed
    }

    const cancel = new vscode.CancellationTokenSource();
    const partial = await build(reopen(), {
      token: cancel.token,
      onProgress: (message) => message.startsWith('Reading symbols (2/') && cancel.cancel(),
    });
    assert.strictEqual(partial.index.complete, false);
    assert.strictEqual(partial.index.files.length, 6);
    assert.deepStrictEqual(
      partial.index.files.slice(0, 2).map((f) => f.symbols[0].name),
      ['v0', 'v1'],
    );
    assert.deepStrictEqual(
      partial.index.files.slice(2).map((f) => f.symbols[0].name),
      ['handler2', 'handler3', 'handler4', 'handler5'], // last run's, still to be read
    );

    extractor.parsed = [];
    const resumed = await build(reopen());
    assert.deepStrictEqual(extractor.parsed, ['f2.ts', 'f3.ts', 'f4.ts', 'f5.ts']);
    assert.strictEqual(resumed.index.complete, true);
    assert.strictEqual(resumed.index.version, partial.index.version + 1);
  });

  test('with nowhere to keep it, indexing still works and nothing is saved', async () => {
    write('a.ts', source(1));
    const cache = new IndexCache(undefined, '1.0.0');
    assert.strictEqual(cache.enabled, false);
    const result = await build(cache);
    assert.strictEqual(result.index.files.length, 1);
    assert.strictEqual(result.saveError, undefined);
    assert.deepStrictEqual(fs.readdirSync(storage), []);
  });

  test('a failed save is reported but the index is still returned', async () => {
    write('a.ts', source(1));
    const blocker = path.join(storage, 'not-a-folder');
    fs.writeFileSync(blocker, '');
    const cache = new IndexCache(vscode.Uri.file(path.join(blocker, 'cache')), '1.0.0');

    const result = await build(cache);
    assert.strictEqual(result.index.files.length, 1);
    assert.ok(result.saveError);
    assert.match(describeCacheUse(result), /^Could not save the index for next time: /);
  });
});
