import * as assert from 'assert';
import * as vscode from 'vscode';
import { CONFIG_SECTION, SETTING_KEYS } from '../../constants';
import type { Chunk, Target, Task, TaskStatus } from '../../models';
import { BoardStore, MappingStore, TaskStore } from '../../store';
import { MAPPED_LINE_COLORS, MappedLineDecorations, linesForFile } from '../../views';
import type { FilePlace } from '../../views';
import { useTestLogger } from '../helpers/logger';
import { MemoryStorage } from '../helpers/memoryStorage';

function task(id: string, status: TaskStatus = 'mapped'): Task {
  return { id, boardId: 'b', title: `Task ${id}`, sourceRow: 2, status, progress: 0 };
}

function target(chunks: Chunk[], path = 'tasks.csv'): Target {
  return { path, chunks, confidence: 0.9, reason: 'Test target.' };
}

const lines = (startLine: number, endLine: number): Chunk => ({ startLine, endLine });

/** For each task: its id, colour and line ranges. */
function summary(places: FilePlace[], lineCount = 20) {
  return linesForFile(places, lineCount).map((entry) => [
    entry.task.id,
    entry.color,
    entry.ranges.map((r) => `${r.chunk.startLine}-${r.chunk.endLine}`),
  ]);
}

suite('Mapped line decorations: what to draw', () => {
  test('two tasks in one file get different colours', () => {
    assert.deepStrictEqual(
      summary([
        { task: task('T-1'), target: target([lines(2, 4)]) },
        { task: task('T-2'), target: target([lines(3, 6)]) },
      ]),
      [
        ['T-1', 0, ['2-4']],
        ['T-2', 1, ['3-6']],
      ],
    );
  });

  test('one task keeps one colour across its places in the file', () => {
    assert.deepStrictEqual(
      summary([
        { task: task('T-1'), target: target([lines(2, 4), lines(8, 8)]) },
        { task: task('T-1'), target: target([lines(12, 14)]) },
      ]),
      [['T-1', 0, ['2-4', '8-8', '12-14']]],
    );
  });

  test('leaves out done tasks, whole-file targets and lines past the end', () => {
    assert.deepStrictEqual(
      summary(
        [
          { task: task('T-1', 'done'), target: target([lines(2, 4)]) },
          { task: task('T-2'), target: target([]) },
          { task: task('T-3'), target: target([lines(30, 40), lines(18, 25)]) },
        ],
        20,
      ),
      [['T-3', 0, ['18-20']]],
      'done and whole-file tasks take no colour; a chunk past the end is cut at the last line',
    );
  });

  test('a task with nothing left to draw takes no colour', () => {
    assert.deepStrictEqual(
      summary([
        { task: task('T-1'), target: target([lines(50, 60)]) },
        { task: task('T-2'), target: target([lines(1, 1)]) },
      ]),
      [['T-2', 0, ['1-1']]],
    );
  });

  test('colours repeat only after every colour is used', () => {
    const places = Array.from({ length: MAPPED_LINE_COLORS.length + 1 }, (_, i) => ({
      task: task(`T-${i}`),
      target: target([lines(i + 1, i + 1)]),
    }));
    assert.deepStrictEqual(
      linesForFile(places, 20).map((entry) => entry.color),
      [0, 1, 2, 3, 4, 5, 0],
    );
  });
});

suite('Mapped line decorations: in the editor', () => {
  useTestLogger();

  // The test window has `sample/` open; its tasks.csv (22 lines) stands in for code.
  const fileUri = () => vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, 'tasks.csv');
  const setting = () => vscode.workspace.getConfiguration(CONFIG_SECTION);

  async function setUp() {
    const storage = new MemoryStorage();
    const boards = new BoardStore(storage);
    const tasks = new TaskStore(storage, boards);
    const mappings = new MappingStore(storage);
    const board = await boards.create('Sprint 4', 'vishal');
    await tasks.importTasks(board.id, [
      { sourceId: 'T-1', title: 'Add rate limiting', sourceRow: 2 },
      { sourceId: 'T-2', title: 'Log failed logins', sourceRow: 3 },
    ]);
    const mapping = (taskId: string, chunks: Chunk[]) => ({
      taskId,
      brief: 'Brief.',
      targets: [target(chunks)],
      newCode: [],
      mappedAt: '2026-12-21T00:00:00.000Z',
      indexVersion: 1,
    });
    await mappings.save(board.id, [mapping('T-1', [lines(2, 4)]), mapping('T-2', [lines(5, 9)])]);
    await vscode.window.showTextDocument(fileUri());
    const decorations = new MappedLineDecorations({ boards, tasks, mappings });
    const drawn = () => decorations.drawnIn(fileUri()).map((entry) => [entry.task.id, entry.color]);
    return { board, tasks, mappings, decorations, drawn };
  }

  teardown(async () => {
    await setting().update(
      SETTING_KEYS.editorShowMappedLines,
      undefined,
      vscode.ConfigurationTarget.Global,
    );
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('marks both tasks in an open file, each in its own colour', async () => {
    const { decorations, drawn } = await setUp();
    assert.deepStrictEqual(drawn(), [
      ['T-1', 0],
      ['T-2', 1],
    ]);
    decorations.dispose();
  });

  test('redraws when a task is done or a mapping is removed', async () => {
    const { board, tasks, mappings, decorations, drawn } = await setUp();
    await tasks.update(board.id, 'T-1', { status: 'done' });
    assert.deepStrictEqual(drawn(), [['T-2', 0]]);
    await mappings.delete(board.id, 'T-2');
    assert.deepStrictEqual(drawn(), []);
    decorations.dispose();
  });

  test('the setting turns the marks off and on again', async () => {
    const { decorations, drawn } = await setUp();
    await setting().update(
      SETTING_KEYS.editorShowMappedLines,
      false,
      vscode.ConfigurationTarget.Global,
    );
    assert.deepStrictEqual(drawn(), []);
    await setting().update(
      SETTING_KEYS.editorShowMappedLines,
      undefined,
      vscode.ConfigurationTarget.Global,
    );
    assert.strictEqual(drawn().length, 2);
    decorations.dispose();
  });
});
