import * as assert from 'assert';
import * as vscode from 'vscode';
import { describePlace, openTarget } from '../../commands/openTarget';
import type { OpenTargetServices, Warn } from '../../commands/openTarget';
import type { PickOne } from '../../commands/quickPick';
import type { Chunk, Target } from '../../models';
import { BoardStore, MappingStore, TaskStore } from '../../store';
import { ChunkNavigator, fitChunk, stepIndex } from '../../views';
import { useTestLogger } from '../helpers/logger';
import { MemoryStorage } from '../helpers/memoryStorage';

/** The test window has `sample/` open; this real file stands in for code. 22 lines. */
const FILE = 'tasks.csv';

function target(chunks: Chunk[], changes: Partial<Target> = {}): Target {
  return { path: FILE, chunks, confidence: 0.9, reason: 'Test target.', ...changes };
}

async function setUp(targets: Target[]) {
  const storage = new MemoryStorage();
  const boards = new BoardStore(storage);
  const tasks = new TaskStore(storage, boards);
  const mappings = new MappingStore(storage);
  const board = await boards.create('Sprint 4', 'vishal');
  await tasks.importTasks(board.id, [
    { sourceId: 'T-1', title: 'Add rate limiting', sourceRow: 2 },
  ]);
  await mappings.save(board.id, [
    {
      taskId: 'T-1',
      brief: 'Brief.',
      targets,
      newCode: [],
      mappedAt: '2026-12-20T00:00:00.000Z',
      indexVersion: 1,
    },
  ]);
  const chunkNavigator = new ChunkNavigator();
  const services: OpenTargetServices = { boards, tasks, mappings, chunkNavigator };
  const warnings: { message: string; actions: string[] }[] = [];
  const warn: Warn = (message, ...actions) => {
    warnings.push({ message, actions });
    return Promise.resolve(undefined);
  };
  const args = (targetIndex: number, chunkIndex?: number) => ({
    boardId: board.id,
    taskId: 'T-1',
    targetIndex,
    chunkIndex,
  });
  return { services, chunkNavigator, warnings, warn, args, board };
}

/** The cursor line in the active editor, 1-based. */
function cursorLine(): number | undefined {
  const editor = vscode.window.activeTextEditor;
  return editor && editor.selection.active.line + 1;
}

function activeFile(): string | undefined {
  return vscode.window.activeTextEditor?.document.uri.path.split('/').pop();
}

suite('Chunk navigation: helpers', () => {
  test('fitChunk keeps chunks inside the file and says when it moved one', () => {
    assert.deepStrictEqual(fitChunk({ startLine: 3, endLine: 8 }, 20), {
      startLine: 3,
      endLine: 8,
      clamped: false,
    });
    assert.deepStrictEqual(fitChunk({ startLine: 15, endLine: 30 }, 20), {
      startLine: 15,
      endLine: 20,
      clamped: true,
    });
    assert.deepStrictEqual(fitChunk({ startLine: 40, endLine: 50 }, 20), {
      startLine: 20,
      endLine: 20,
      clamped: true,
    });
    assert.deepStrictEqual(fitChunk({ startLine: 0, endLine: 2, symbolName: 'x' }, 20), {
      startLine: 1,
      endLine: 2,
      symbolName: 'x',
      clamped: true,
    });
  });

  test('stepIndex wraps around at both ends', () => {
    assert.strictEqual(stepIndex(0, 3, 1), 1);
    assert.strictEqual(stepIndex(2, 3, 1), 0);
    assert.strictEqual(stepIndex(0, 3, -1), 2);
    assert.strictEqual(stepIndex(0, 1, 1), 0);
    assert.strictEqual(stepIndex(0, 0, 1), 0);
  });

  test('describePlace names the symbol when there is one', () => {
    assert.strictEqual(
      describePlace(target([], { symbol: 'handleLogin' })),
      `${FILE} › handleLogin`,
    );
    assert.strictEqual(describePlace(target([])), FILE);
  });
});

suite('Open Target and chunk navigation', () => {
  useTestLogger();

  teardown(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('opens the file at the first chunk and shows "1 of 3"', async () => {
    const { services, chunkNavigator, args, warn, warnings } = await setUp([
      target([
        { startLine: 3, endLine: 5 },
        { startLine: 10, endLine: 12 },
        { startLine: 18, endLine: 18 },
      ]),
    ]);

    assert.strictEqual(await openTarget(services, args(0), { warn }), true);

    assert.strictEqual(activeFile(), FILE);
    assert.strictEqual(cursorLine(), 3);
    assert.ok(vscode.window.activeTextEditor!.selection.isEmpty, 'nothing selected');
    assert.strictEqual(chunkNavigator.statusText, '$(location) 1 of 3');
    assert.deepStrictEqual(warnings, []);
    chunkNavigator.dispose();
  });

  test('Next moves to chunk 2 of 3, and Next and Previous wrap around', async () => {
    const { services, chunkNavigator, args, warn } = await setUp([
      target([
        { startLine: 3, endLine: 5 },
        { startLine: 10, endLine: 12 },
        { startLine: 18, endLine: 18 },
      ]),
    ]);
    await openTarget(services, args(0), { warn });

    chunkNavigator.next();
    assert.strictEqual(chunkNavigator.statusText, '$(location) 2 of 3');
    assert.strictEqual(cursorLine(), 10);

    chunkNavigator.next();
    chunkNavigator.next();
    assert.strictEqual(
      chunkNavigator.statusText,
      '$(location) 1 of 3',
      'after the last, the first',
    );

    chunkNavigator.previous();
    assert.strictEqual(
      chunkNavigator.statusText,
      '$(location) 3 of 3',
      'before the first, the last',
    );
    assert.strictEqual(cursorLine(), 18);
    chunkNavigator.dispose();
  });

  test('the chunk commands and their shortcuts are declared, and do nothing when idle', async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'task-mapper');
    await ext?.activate();
    const declared: string[] = ext?.packageJSON.contributes.keybindings.map(
      (k: { command: string }) => k.command,
    );
    assert.deepStrictEqual(declared, ['taskMapper.nextChunk', 'taskMapper.previousChunk']);
    for (const id of [
      'taskMapper.nextChunk',
      'taskMapper.previousChunk',
      'taskMapper.stopChunkNavigation',
    ]) {
      // With nothing to navigate, they do nothing and don't throw.
      await vscode.commands.executeCommand(id);
    }
  });

  test('can start at a given chunk', async () => {
    const { services, chunkNavigator, args, warn } = await setUp([
      target([
        { startLine: 3, endLine: 5 },
        { startLine: 10, endLine: 12 },
      ]),
    ]);
    await openTarget(services, args(0, 1), { warn });
    assert.strictEqual(chunkNavigator.statusText, '$(location) 2 of 2');
    assert.strictEqual(cursorLine(), 10);
    chunkNavigator.dispose();
  });

  test('a one-chunk target shows "1 of 1"; a whole-file target opens at the top', async () => {
    const { services, chunkNavigator, args, warn } = await setUp([
      target([{ startLine: 7, endLine: 9 }]),
      target([]),
    ]);
    await openTarget(services, args(0), { warn });
    assert.strictEqual(chunkNavigator.statusText, '$(location) 1 of 1');
    assert.strictEqual(cursorLine(), 7);

    await openTarget(services, args(1), { warn });
    assert.strictEqual(chunkNavigator.position, undefined, 'nothing to step through');
    assert.strictEqual(chunkNavigator.statusText, '');
    assert.strictEqual(cursorLine(), 1);
    chunkNavigator.dispose();
  });

  test('lines past the end open at the nearest line and offer Map Again', async () => {
    const { services, chunkNavigator, args, warn, warnings } = await setUp([
      target([
        { startLine: 4, endLine: 6 },
        { startLine: 200, endLine: 230 },
      ]),
    ]);
    assert.strictEqual(await openTarget(services, args(0, 1), { warn }), true);

    const lastLine = vscode.window.activeTextEditor!.document.lineCount;
    assert.strictEqual(cursorLine(), lastLine);
    assert.strictEqual(warnings.length, 1);
    assert.ok(warnings[0].message.includes('L200–230 is past the end of the file'));
    assert.deepStrictEqual(warnings[0].actions, ['Map Again']);
    chunkNavigator.dispose();
  });

  test('a missing file shows a warning with Map Again, never an error', async () => {
    const { services, chunkNavigator, args, warn, warnings } = await setUp([
      target([{ startLine: 1, endLine: 2 }], { path: 'src/gone.ts' }),
    ]);
    assert.strictEqual(await openTarget(services, args(0), { warn }), false);
    assert.strictEqual(warnings.length, 1);
    assert.ok(warnings[0].message.startsWith('Target no longer exists: src/gone.ts'));
    assert.deepStrictEqual(warnings[0].actions, ['Map Again']);
    assert.strictEqual(chunkNavigator.position, undefined);
    chunkNavigator.dispose();
  });

  test('a target that is no longer in the mapping is reported', async () => {
    const { services, chunkNavigator, args, warn, warnings } = await setUp([target([])]);
    assert.strictEqual(await openTarget(services, args(5), { warn }), false);
    assert.strictEqual(warnings.length, 1);
    chunkNavigator.dispose();
  });

  test('switching to another file hides "1 of N"; coming back shows it again', async () => {
    const { services, chunkNavigator, args, warn } = await setUp([
      target([
        { startLine: 3, endLine: 5 },
        { startLine: 10, endLine: 12 },
      ]),
    ]);
    await openTarget(services, args(0), { warn });
    const ours = vscode.window.activeTextEditor!.document;

    const other = await vscode.workspace.openTextDocument({ content: 'other file' });
    await vscode.window.showTextDocument(other);
    assert.strictEqual(chunkNavigator.statusText, '');
    assert.ok(chunkNavigator.position, 'navigation is kept');

    await vscode.window.showTextDocument(ours);
    assert.strictEqual(chunkNavigator.statusText, '$(location) 1 of 2');
    chunkNavigator.dispose();
  });

  test('stop ends navigation', async () => {
    const { services, chunkNavigator, args, warn } = await setUp([
      target([
        { startLine: 3, endLine: 5 },
        { startLine: 10, endLine: 12 },
      ]),
    ]);
    await openTarget(services, args(0), { warn });
    chunkNavigator.stop();
    assert.strictEqual(chunkNavigator.position, undefined);
    assert.strictEqual(chunkNavigator.statusText, '');
    chunkNavigator.next(); // does nothing
    assert.strictEqual(chunkNavigator.position, undefined);
    chunkNavigator.dispose();
  });

  test('from the palette, lists every mapped target and opens the one chosen', async () => {
    const { services, chunkNavigator, warn } = await setUp([
      target([{ startLine: 3, endLine: 5 }], { symbol: 'handleLogin' }),
      target([]),
    ]);
    const offered: string[] = [];
    const pick: PickOne = (items) => {
      offered.push(...items.map((i) => `${i.label} | ${i.description} | ${i.detail}`));
      return Promise.resolve(items[0]);
    };

    assert.strictEqual(await openTarget(services, undefined, { pick, warn }), true);
    assert.deepStrictEqual(offered, [
      `${FILE} › handleLogin | L3–5 | T-1 · Add rate limiting`,
      `${FILE} | Whole file | T-1 · Add rate limiting`,
    ]);
    assert.strictEqual(cursorLine(), 3);

    const cancel: PickOne = () => Promise.resolve(undefined);
    assert.strictEqual(await openTarget(services, undefined, { pick: cancel, warn }), false);
    chunkNavigator.dispose();
  });
});
