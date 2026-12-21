import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { reindexWorkspace } from '../../commands/reindex';
import type { ReindexServices } from '../../commands/reindex';
import { IndexCache, SymbolExtractor } from '../../indexer';
import type { CodeIndex, CodeSymbol, IndexedFile, Target, TaskStatus } from '../../models';
import { BoardStore, MappingStore, TaskStore } from '../../store';
import { checkDrift, describeDrift, followTarget } from '../../watcher';
import { useTestLogger } from '../helpers/logger';
import { MemoryStorage } from '../helpers/memoryStorage';
import { grammarsDir } from '../helpers/symbols';

const PATH = 'src/auth/login.ts';

function symbol(name: string, startLine: number, endLine: number): CodeSymbol {
  return { name, kind: 'function', exported: true, startLine, endLine };
}

function file(
  hash: string,
  symbols: CodeSymbol[],
  changes: Partial<IndexedFile> = {},
): IndexedFile {
  return {
    path: PATH,
    language: 'typescript',
    sizeBytes: 100,
    contentHash: hash,
    lineCount: 60,
    source: 'tree-sitter',
    symbols,
    ...changes,
  };
}

function target(chunks: Target['chunks'], changes: Partial<Target> = {}): Target {
  return {
    path: PATH,
    symbol: 'handleLogin',
    chunks,
    confidence: 0.9,
    reason: 'Handles login.',
    ...changes,
  };
}

const whole = { startLine: 10, endLine: 20, symbolName: 'handleLogin' };
const BEFORE = file('a', [symbol('handleLogin', 10, 20), symbol('logout', 30, 35)]);

suite('Line drift: following one target', () => {
  test('adding lines above a function moves its range', () => {
    const after = file('b', [symbol('handleLogin', 13, 23)]);
    assert.deepStrictEqual(followTarget(target([whole]), BEFORE, after, true)?.target.chunks, [
      { startLine: 13, endLine: 23, symbolName: 'handleLogin' },
    ]);
  });

  test('a function that grew keeps covering all of it', () => {
    const after = file('b', [symbol('handleLogin', 10, 26)]);
    assert.deepStrictEqual(followTarget(target([whole]), BEFORE, after, true)?.target.chunks, [
      { startLine: 10, endLine: 26, symbolName: 'handleLogin' },
    ]);
  });

  test('a few lines inside a function move with it and stay inside it', () => {
    const inside = { startLine: 12, endLine: 14, symbolName: 'handleLogin' };
    const moved = file('b', [symbol('handleLogin', 15, 25)]);
    assert.deepStrictEqual(followTarget(target([inside]), BEFORE, moved, true)?.target.chunks, [
      { startLine: 17, endLine: 19, symbolName: 'handleLogin' },
    ]);
    const shrunk = file('b', [symbol('handleLogin', 10, 12)]);
    assert.deepStrictEqual(followTarget(target([inside]), BEFORE, shrunk, true)?.target.chunks, [
      { startLine: 12, endLine: 12, symbolName: 'handleLogin' },
    ]);
  });

  test('a renamed or deleted function marks the target missing and keeps its lines', () => {
    const after = file('b', [symbol('signIn', 10, 20)]);
    const followed = followTarget(target([whole]), BEFORE, after, true);
    assert.strictEqual(followed?.lost, 'handleLogin is no longer in src/auth/login.ts');
    assert.strictEqual(followed.target.missing, followed.lost);
    assert.deepStrictEqual(followed.target.chunks, [whole]);
  });

  test('a gone file marks the target missing, unless indexing stopped early', () => {
    assert.strictEqual(
      followTarget(target([whole]), BEFORE, undefined, true)?.lost,
      'src/auth/login.ts no longer exists',
    );
    assert.strictEqual(followTarget(target([whole]), BEFORE, undefined, false), undefined);
  });

  test('changes nothing when the file is the same, unreadable, or already reported', () => {
    assert.strictEqual(followTarget(target([whole]), BEFORE, BEFORE, true), undefined);
    const pathOnly = file('b', [], { source: 'none' });
    assert.strictEqual(followTarget(target([whole]), BEFORE, pathOnly, true), undefined);
    const after = file('b', [symbol('signIn', 10, 20)]);
    const reported = target([whole], { missing: 'handleLogin is no longer in src/auth/login.ts' });
    assert.strictEqual(followTarget(reported, BEFORE, after, true), undefined);
  });

  test('a function that comes back is found again', () => {
    const reported = target([whole], { missing: 'handleLogin is no longer in src/auth/login.ts' });
    const followed = followTarget(reported, BEFORE, BEFORE, true);
    assert.ok(followed, 'the target changes: it is no longer missing');
    assert.strictEqual(followed.target.missing, undefined);
    assert.strictEqual(followed.lost, undefined);
  });

  test('picks the same-named function nearest the old lines, and leaves plain lines alone', () => {
    const after = file('b', [symbol('handleLogin', 2, 5), symbol('handleLogin', 14, 24)]);
    assert.deepStrictEqual(followTarget(target([whole]), BEFORE, after, true)?.target.chunks, [
      { startLine: 14, endLine: 24, symbolName: 'handleLogin' },
    ]);
    const plain = target([{ startLine: 40, endLine: 42 }], { symbol: undefined });
    assert.strictEqual(followTarget(plain, BEFORE, file('b', []), true), undefined);
  });
});

suite('Line drift: tasks and mappings', () => {
  useTestLogger();

  const index = (version: number, files: IndexedFile[]): CodeIndex => ({
    version,
    builtAt: '2026-12-21T00:00:00.000Z',
    complete: true,
    files,
    skipped: {},
  });

  async function setUp(statuses: Record<string, TaskStatus>) {
    const storage = new MemoryStorage();
    const boards = new BoardStore(storage);
    const tasks = new TaskStore(storage, boards);
    const mappings = new MappingStore(storage);
    const board = await boards.create('Sprint 4', 'vishal');
    const ids = Object.keys(statuses);
    await tasks.importTasks(
      board.id,
      ids.map((id, i) => ({ sourceId: id, title: `Task ${id}`, sourceRow: i + 2 })),
    );
    for (const id of ids) {
      await tasks.update(board.id, id, { status: statuses[id] });
    }
    await mappings.save(
      board.id,
      ids.map((taskId) => ({
        taskId,
        brief: 'Brief.',
        targets: [target([whole])],
        newCode: [],
        mappedAt: '2026-12-20T00:00:00.000Z',
        indexVersion: 1,
      })),
    );
    return { services: { boards, tasks, mappings }, board, tasks, mappings };
  }

  test('a lost function makes a Mapped task Stale, but a task in progress keeps its status', async () => {
    const { services, board, tasks } = await setUp({
      'T-1': 'mapped',
      'T-2': 'needs_review',
      'T-3': 'in_development',
      'T-4': 'mapping',
    });
    const after = index(2, [file('b', [symbol('signIn', 10, 20)])]);
    const result = await checkDrift(services, index(1, [BEFORE]), after, { canTellGone: true });

    const status = (id: string) => tasks.get(board.id, id)?.status;
    assert.deepStrictEqual(['T-1', 'T-2', 'T-3', 'T-4'].map(status), [
      'stale',
      'stale',
      'in_development',
      'mapping',
    ]);
    assert.strictEqual(
      tasks.get(board.id, 'T-3')?.mappingNote,
      'handleLogin is no longer in src/auth/login.ts. Map the task again to find its code.',
    );
    assert.deepStrictEqual(
      result.lost.map((entry) => [entry.taskId, entry.becameStale]),
      [
        ['T-1', true],
        ['T-2', true],
        ['T-3', false],
      ],
    );
    assert.strictEqual(describeDrift(result), '3 tasks lost a place (2 now Stale).');
  });

  test('moved lines are saved, with the new index version', async () => {
    const { services, board, tasks, mappings } = await setUp({ 'T-1': 'mapped' });
    const after = index(2, [file('b', [symbol('handleLogin', 13, 23)])]);
    const result = await checkDrift(services, index(1, [BEFORE]), after, { canTellGone: true });

    const mapping = mappings.get(board.id, 'T-1');
    assert.deepStrictEqual(mapping?.targets[0].chunks, [
      { startLine: 13, endLine: 23, symbolName: 'handleLogin' },
    ]);
    assert.strictEqual(mapping.indexVersion, 2);
    assert.strictEqual(tasks.get(board.id, 'T-1')?.status, 'mapped');
    assert.strictEqual(describeDrift(result), 'Followed 1 moved place.');
  });

  test('a file that could not be read this time is not taken as deleted', async () => {
    const { services, board, tasks } = await setUp({ 'T-1': 'mapped' });
    const result = await checkDrift(services, index(1, [BEFORE]), index(2, []), {
      unreadable: new Set([PATH]),
      canTellGone: true,
    });
    assert.deepStrictEqual(result, { moved: 0, lost: [] });
    assert.strictEqual(tasks.get(board.id, 'T-1')?.status, 'mapped');
    assert.strictEqual(describeDrift(result), '');
  });
});

suite('Line drift: Re-index Workspace on real files', () => {
  useTestLogger();

  // The test window has `sample/` open; the fixture is written there and removed afterwards.
  const FIXTURE = 'drift-fixture';
  const root = () => vscode.workspace.workspaceFolders![0].uri;
  const fileUri = () => vscode.Uri.joinPath(root(), FIXTURE, 'login.ts');
  const write = (text: string) =>
    vscode.workspace.fs.writeFile(fileUri(), new TextEncoder().encode(text));
  let storageDir: string;
  let extractor: SymbolExtractor;

  suiteSetup(() => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-mapper-drift-'));
    extractor = new SymbolExtractor(grammarsDir());
  });

  suiteTeardown(async () => {
    extractor.dispose();
    fs.rmSync(storageDir, { recursive: true, force: true });
    await vscode.workspace.fs.delete(vscode.Uri.joinPath(root(), FIXTURE), { recursive: true });
  });

  test('adding lines above a function updates the range; renaming it makes the task Stale', async () => {
    const code = [
      'export function handleLogin(user: string): boolean {',
      '  return user.length > 0;',
      '}',
      '',
      'export function logout(): void {',
      '  return;',
      '}',
      '',
    ];
    await write(code.join('\n'));

    const storage = new MemoryStorage();
    const boards = new BoardStore(storage);
    const tasks = new TaskStore(storage, boards);
    const mappings = new MappingStore(storage);
    const services: ReindexServices = {
      boards,
      tasks,
      mappings,
      symbols: extractor,
      indexCache: new IndexCache(vscode.Uri.file(storageDir), '1.0.0'),
    };
    const first = await reindexWorkspace(services);
    const indexed = first?.index.files.find((f) => f.path === `${FIXTURE}/login.ts`);
    const login = indexed?.symbols.find((s) => s.name === 'handleLogin');
    assert.ok(login, 'handleLogin is in the index');
    assert.deepStrictEqual([login.startLine, login.endLine], [1, 3]);

    const board = await boards.create('Sprint 4', 'vishal');
    await tasks.importTasks(board.id, [
      { sourceId: 'T-1', title: 'Add rate limiting', sourceRow: 2 },
    ]);
    await tasks.update(board.id, 'T-1', { status: 'mapped' });
    const place: Target = {
      path: `${FIXTURE}/login.ts`,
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
        mappedAt: '2026-12-21T00:00:00.000Z',
        indexVersion: first!.index.version,
      },
    ]);
    const chunk = () => mappings.get(board.id, 'T-1')?.targets[0].chunks[0];

    await write(['// Rate limits', '// for login', '', ...code].join('\n'));
    await reindexWorkspace(services);
    assert.deepStrictEqual(chunk(), { startLine: 4, endLine: 6, symbolName: 'handleLogin' });
    assert.strictEqual(tasks.get(board.id, 'T-1')?.status, 'mapped');

    await write(code.join('\n').replace('handleLogin', 'signIn'));
    await reindexWorkspace(services);
    const task = tasks.get(board.id, 'T-1');
    assert.strictEqual(task?.status, 'stale');
    assert.strictEqual(
      task.mappingNote,
      `handleLogin is no longer in ${FIXTURE}/login.ts. Map the task again to find its code.`,
    );
    assert.strictEqual(
      mappings.get(board.id, 'T-1')?.targets[0].missing,
      `handleLogin is no longer in ${FIXTURE}/login.ts`,
    );
  });
});
