import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { describeWalk, walkPaths, walkWorkspace } from '../../indexer';
import type { IndexSettings } from '../../settings';

const SETTINGS: IndexSettings = { maxFiles: 5000, maxFileSizeBytes: 1024, exclude: ['docs/'] };

/** Writes `files` (path → content) under a new temporary folder and returns it. */
function makeRepo(files: Record<string, string | Uint8Array>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-mapper-walk-'));
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

function folder(root: string, name = path.basename(root), index = 0): vscode.WorkspaceFolder {
  return { uri: vscode.Uri.file(root), name, index };
}

/** A small repo with one of everything the walker should keep or skip. */
function sampleRepo(): string {
  const root = makeRepo({
    'src/app.ts': 'export const app = 1;\n',
    'src/util/helpers.ts': 'export function help() {}\n',
    'README.md': '# Sample\n',
    '.gitignore': 'generated/\n*.log\n',
    'generated/client.ts': '// generated\n',
    'debug.log': 'log\n',
    'packages/a/.gitignore': '!keep.log\n',
    'packages/a/keep.log': 'kept by a nested .gitignore\n',
    '.git/info/exclude': 'local-notes.md\n',
    '.git/HEAD': 'ref: refs/heads/main\n',
    'local-notes.md': 'private\n',
    'node_modules/lib/index.js': 'module.exports = 1;\n',
    'dist/app.js': 'var app = 1;\n',
    '.env': 'API_KEY=secret\n',
    '.env.local': 'API_KEY=secret\n',
    'config/server.pem': '-----BEGIN PRIVATE KEY-----\n',
    id_rsa: '-----BEGIN OPENSSH PRIVATE KEY-----\n',
    'package-lock.json': '{}\n',
    'vendor/jquery.min.js': 'x\n',
    'docs/guide.md': '# Guide\n',
    'logo.png': new Uint8Array([137, 80, 78, 71]),
    blob: new Uint8Array([104, 105, 0, 1]),
    'big.txt': 'x'.repeat(2000),
  });
  fs.symlinkSync(path.join(root, 'src'), path.join(root, 'src-link'));
  return root;
}

suite('File walker', () => {
  test('returns only source files: node_modules, .env and the rest are left out', async () => {
    const result = await walkWorkspace([folder(sampleRepo())], SETTINGS);

    assert.deepStrictEqual(
      result.files.map((f) => f.path),
      [
        '.gitignore',
        'README.md',
        'packages/a/.gitignore',
        'packages/a/keep.log',
        'src/app.ts',
        'src/util/helpers.ts',
      ],
    );
    assert.deepStrictEqual(result.skipped, {
      gitignore: 3, // generated/, debug.log, local-notes.md (.git/info/exclude)
      excluded: 6, // .git/, node_modules/, dist/, package-lock.json, jquery.min.js, docs/ (setting)
      secret: 4, // .env, .env.local, server.pem, id_rsa
      binary: 2, // logo.png by extension, blob by its null byte
      tooLarge: 1,
      symlink: 1,
    });
    assert.strictEqual(result.truncated, false);
    assert.strictEqual(result.cancelled, false);
    assert.strictEqual(result.files[4].size, 'export const app = 1;\n'.length);
    assert.ok(result.files[4].uri.fsPath.endsWith(path.join('src', 'app.ts')));
  });

  test('secret files are left out even when .gitignore re-includes them', async () => {
    const root = makeRepo({ '.gitignore': '!.env\n', '.env': 'KEY=1\n', 'a.ts': '' });
    const result = await walkWorkspace([folder(root)], SETTINGS);
    assert.deepStrictEqual(
      result.files.map((f) => f.path),
      ['.gitignore', 'a.ts'],
    );
    assert.strictEqual(result.skipped.secret, 1);
  });

  test('with no .gitignore only the built-in excludes apply', async () => {
    const root = makeRepo({ 'a.log': 'x', 'node_modules/x.js': '', 'src/b.py': 'pass\n' });
    const result = await walkWorkspace([folder(root)], { ...SETTINGS, exclude: [] });
    assert.deepStrictEqual(
      result.files.map((f) => f.path),
      ['a.log', 'src/b.py'],
    );
  });

  test('stops at maxFiles and says so', async () => {
    const root = makeRepo({ 'a.ts': '', 'b.ts': '', 'c.ts': '' });
    const result = await walkWorkspace([folder(root)], { ...SETTINGS, maxFiles: 2 });
    assert.deepStrictEqual(
      result.files.map((f) => f.path),
      ['a.ts', 'b.ts'],
    );
    assert.strictEqual(result.truncated, true);
    assert.match(describeWalk(result), /stopped at the limit of 2/);
  });

  test('exactly maxFiles files is not truncated', async () => {
    const root = makeRepo({ 'a.ts': '', 'b.ts': '' });
    const result = await walkWorkspace([folder(root)], { ...SETTINGS, maxFiles: 2 });
    assert.strictEqual(result.files.length, 2);
    assert.strictEqual(result.truncated, false);
  });

  test('a cancelled walk stops and keeps what it found', async () => {
    const root = makeRepo({ 'a.ts': '' });
    const source = new vscode.CancellationTokenSource();
    source.cancel();
    const result = await walkWorkspace([folder(root)], SETTINGS, source.token);
    assert.strictEqual(result.cancelled, true);
    assert.deepStrictEqual(result.files, []);
    source.dispose();
  });

  test('multi-root: paths start with the folder name and excludes apply per folder', async () => {
    const api = makeRepo({ 'src/server.ts': '', 'docs/api.md': '' });
    const web = makeRepo({ 'src/page.tsx': '', '.gitignore': 'src/\n' });
    const result = await walkWorkspace([folder(api, 'api', 0), folder(web, 'web', 1)], SETTINGS);
    assert.deepStrictEqual(
      result.files.map((f) => f.path),
      ['api/src/server.ts', 'web/.gitignore'],
    );
    assert.strictEqual(result.skipped.excluded, 1);
    assert.strictEqual(result.skipped.gitignore, 1);
  });

  test('describes a walk in one line', () => {
    const files = [{ uri: vscode.Uri.file('/a'), path: 'a', size: 1, contentHash: '' }];
    assert.strictEqual(
      describeWalk({
        files,
        skipped: { gitignore: 6, excluded: 2, secret: 1, binary: 0, tooLarge: 0, symlink: 0 },
        truncated: false,
        cancelled: false,
      }),
      'Found 1 file to index. Skipped 9: 6 in .gitignore, 2 excluded, 1 secret file.',
    );
  });
});

suite('File walker: just some files', () => {
  test('checks each file as the full walk would', async () => {
    const root = sampleRepo();
    const uri = (file: string) => vscode.Uri.file(path.join(root, file));
    const result = await walkPaths([folder(root)], SETTINGS, [
      uri('src/app.ts'),
      uri('packages/a/keep.log'),
      uri('debug.log'),
      uri('generated/client.ts'),
      uri('.env'),
      uri('big.txt'),
      uri('docs/guide.md'),
      uri('node_modules/lib/index.js'),
      uri('src/deleted.ts'),
      vscode.Uri.file(path.join(os.tmpdir(), 'outside.ts')),
    ]);

    assert.deepStrictEqual(
      result.files.map((f) => f.path),
      ['src/app.ts', 'packages/a/keep.log'],
    );
    // Files in left-out folders (generated/, docs/, node_modules/) are dropped without a word.
    assert.deepStrictEqual(result.skipped, ['debug.log', '.env', 'big.txt']);
    assert.deepStrictEqual(result.gone, ['src/deleted.ts']);
    assert.strictEqual(result.needsFullWalk, false);
  });

  test('a changed folder or ignore file needs a full walk', async () => {
    const root = sampleRepo();
    for (const file of ['src', '.gitignore', '.git/info/exclude']) {
      const result = await walkPaths([folder(root)], SETTINGS, [
        vscode.Uri.file(path.join(root, file)),
      ]);
      assert.strictEqual(result.needsFullWalk, true, file);
    }
  });
});
