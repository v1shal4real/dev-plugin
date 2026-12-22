import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { reindexWorkspace } from '../../commands/reindex';
import { IndexCache, SymbolExtractor } from '../../indexer';
import type { Target } from '../../models';
import { BoardStore, MappingStore, TaskStore } from '../../store';
import { CodeWatcher, reindexChanged } from '../../watcher';
import type { WatcherServices } from '../../watcher';
import { useTestLogger } from '../helpers/logger';
import { MemoryStorage } from '../helpers/memoryStorage';
import { grammarsDir } from '../helpers/symbols';

/** Resolves once `check` is true; fails after `ms`. */
async function waitFor(check: () => boolean, ms: number, what: string): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    assert.ok(Date.now() < until, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

suite('File watcher', () => {
  useTestLogger();

  // The test window has `sample/` open; the fixture is written there and removed afterwards.
  const FIXTURE = 'watcher-fixture';
  const PATH = `${FIXTURE}/login.ts`;
  const root = () => vscode.workspace.workspaceFolders![0].uri;
  const uriOf = (file: string) => vscode.Uri.joinPath(root(), file);
  const fileUri = () => uriOf(PATH);
  const write = (text: string, file = PATH) =>
    vscode.workspace.fs.writeFile(uriOf(file), new TextEncoder().encode(text));
  const code = [
    'export function handleLogin(user: string): boolean {',
    '  return user.length > 0;',
    '}',
    '',
  ].join('\n');
  let storageDir: string;
  let extractor: SymbolExtractor;
  let watcher: CodeWatcher | undefined;

  suiteSetup(() => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-mapper-watch-'));
    extractor = new SymbolExtractor(grammarsDir());
  });

  teardown(() => watcher?.dispose());

  suiteTeardown(async () => {
    extractor.dispose();
    fs.rmSync(storageDir, { recursive: true, force: true });
    await vscode.workspace.fs
      .delete(vscode.Uri.joinPath(root(), FIXTURE), { recursive: true })
      .then(undefined, () => undefined);
  });

  async function setup(file = PATH) {
    await write(code, file);
    const storage = new MemoryStorage();
    const boards = new BoardStore(storage);
    const tasks = new TaskStore(storage, boards);
    const mappings = new MappingStore(storage);
    const indexCache = new IndexCache(vscode.Uri.file(storageDir), '1.0.0');
    await indexCache.clear();
    const services: WatcherServices = { boards, tasks, mappings, symbols: extractor, indexCache };
    const first = await reindexWorkspace(services);

    const board = await boards.create('Sprint 4', 'vishal');
    await tasks.importTasks(board.id, [{ sourceId: 'T-1', title: 'Rate limits', sourceRow: 2 }]);
    await tasks.update(board.id, 'T-1', { status: 'mapped' });
    const place: Target = {
      path: file,
      symbol: 'handleLogin',
      chunks: [{ startLine: 1, endLine: 3, symbolName: 'handleLogin' }],
      confidence: 0.9,
      reason: 'Handles login.',
    };
    await mappings.save(board.id, [
      {
        taskId: 'T-1',
        brief: 'Brief.',
        targets: [place],
        newCode: [],
        mappedAt: '2026-12-22T00:00:00.000Z',
        indexVersion: first!.index.version,
      },
    ]);
    watcher = new CodeWatcher(services, 200);
    return {
      services,
      chunk: () => mappings.get(board.id, 'T-1')?.targets[0].chunks[0],
      task: () => tasks.get(board.id, 'T-1'),
    };
  }

  test('saving a file re-indexes it and moves its mapped lines within 3 seconds', async () => {
    const { services, chunk, task } = await setup();
    const version = (await services.indexCache.load())!.version;

    await write(`// Rate limits\n// for login\n\n${code}`);
    await waitFor(() => chunk()?.startLine === 4, 3000, 'the mapped lines to move');
    assert.deepStrictEqual(chunk(), { startLine: 4, endLine: 6, symbolName: 'handleLogin' });
    assert.strictEqual(task()?.status, 'mapped');

    const index = (await services.indexCache.load())!;
    assert.strictEqual(index.version, version + 1);
    const login = index.files.find((f) => f.path === PATH)?.symbols[0];
    assert.deepStrictEqual([login?.startLine, login?.endLine], [4, 6]);
  });

  test('deleting a mapped file makes its task Stale', async () => {
    const { task } = await setup();

    await vscode.workspace.fs.delete(fileUri());
    await waitFor(() => task()?.status === 'stale', 3000, 'the task to become Stale');
    assert.strictEqual(
      task()?.mappingNote,
      `${PATH} no longer exists. Map the task again to find its code.`,
    );
  });

  test('deleting a folder drops every file under it, and only those', async () => {
    const inFolder = `${FIXTURE}/auth/login.ts`;
    // Starts with the folder's name, so a prefix check without the slash would drop it too.
    const sibling = `${FIXTURE}/authz.ts`;
    await write(code, sibling);
    const { services, task } = await setup(inFolder);
    // Some systems report only the folder: pass just that, without the watcher's own events.
    watcher?.dispose();

    await vscode.workspace.fs.delete(uriOf(`${FIXTURE}/auth`), { recursive: true });
    await reindexChanged(services, [uriOf(`${FIXTURE}/auth`)]);
    assert.strictEqual(task()?.status, 'stale');
    assert.strictEqual(
      task()?.mappingNote,
      `${inFolder} no longer exists. Map the task again to find its code.`,
    );
    const paths = (await services.indexCache.load())!.files.map((f) => f.path);
    assert.ok(!paths.includes(inFolder), 'the deleted file is out of the index');
    assert.ok(paths.includes(sibling), 'the sibling file is still indexed');
  });

  test('does nothing before the workspace has been indexed', async () => {
    const storage = new MemoryStorage();
    const boards = new BoardStore(storage);
    const indexCache = new IndexCache(vscode.Uri.file(storageDir), '1.0.0');
    await indexCache.clear();
    watcher = new CodeWatcher(
      {
        boards,
        tasks: new TaskStore(storage, boards),
        mappings: new MappingStore(storage),
        symbols: extractor,
        indexCache,
      },
      10,
    );
    watcher.add(fileUri());
    await new Promise((resolve) => setTimeout(resolve, 50));
    await watcher.idle;
    assert.strictEqual(await indexCache.load(), undefined);
  });
});
