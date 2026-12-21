import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { importTasks } from '../../commands/importTasks';
import { openTarget } from '../../commands/openTarget';
import { COMMAND_IDS } from '../../constants';
import type { Target } from '../../models';
import { BoardStore, MappingStore, TaskStore } from '../../store';
import {
  ChunkNavigator,
  TARGET_CONTEXT,
  TaskTreeProvider,
  describeTargetLines,
  groupByStatus,
} from '../../views';
import type { OpenTargetArgs } from '../../views';
import type { StatusNode, TargetNode, TaskNode, TaskTreeNode } from '../../views';
import { useTestLogger } from '../helpers/logger';
import { MemoryStorage } from '../helpers/memoryStorage';

const SAMPLE_CSV = vscode.Uri.file(path.resolve(__dirname, '../../../sample/tasks.csv'));

function setUp() {
  const storage = new MemoryStorage();
  const boards = new BoardStore(storage);
  const tasks = new TaskStore(storage, boards);
  const mappings = new MappingStore(storage);
  const provider = new TaskTreeProvider({ boards, tasks, mappings });
  return { boards, tasks, mappings, provider };
}

/** A board with one task, T-1, mapped to the given places. */
async function setUpMapped(targets: Target[]) {
  const setup = setUp();
  const board = await setup.boards.create('Sprint 4', 'vishal');
  await setup.tasks.importTasks(board.id, [
    { sourceId: 'T-1', title: 'Add rate limiting', sourceRow: 2 },
  ]);
  await setup.mappings.save(board.id, [
    {
      taskId: 'T-1',
      brief: 'Brief.',
      targets,
      newCode: [],
      mappedAt: '2026-12-21T00:00:00.000Z',
      indexVersion: 1,
    },
  ]);
  const [group] = setup.provider.getChildren();
  const [taskNode] = setup.provider.getChildren(group) as TaskNode[];
  return { ...setup, board, taskNode };
}

const LOGIN: Target = {
  path: 'src/auth/login.ts',
  symbol: 'handleLogin',
  chunks: [
    { startLine: 12, endLine: 40 },
    { startLine: 55, endLine: 55 },
  ],
  confidence: 0.92,
  reason: 'Handles the login request.',
};
const ROUTES: Target = { path: 'src/routes.ts', chunks: [], confidence: 0.6, reason: '' };

function labelOf(provider: TaskTreeProvider, node: TaskTreeNode): string {
  const { label } = provider.getTreeItem(node);
  return typeof label === 'string' ? label : (label?.label ?? '');
}

suite('TaskTreeProvider', () => {
  useTestLogger();

  test('is empty with no board, so the welcome message shows', () => {
    const { provider } = setUp();
    assert.deepStrictEqual(provider.getChildren(), []);
    provider.dispose();
  });

  test('is empty for a board with no tasks', async () => {
    const { boards, provider } = setUp();
    await boards.create('Sprint 12', 'vishal');
    assert.deepStrictEqual(provider.getChildren(), []);
    provider.dispose();
  });

  test('imported tasks appear under a Not Mapped header', async () => {
    const { boards, tasks, provider } = setUp();
    await boards.create('Sprint 12', 'vishal');
    await importTasks({ boards, tasks }, SAMPLE_CSV);

    const groups = provider.getChildren();
    assert.strictEqual(groups.length, 1);
    const header = provider.getTreeItem(groups[0]);
    assert.strictEqual(header.label, 'Not Mapped');
    assert.strictEqual(header.description, '20');
    assert.strictEqual(header.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);

    const children = provider.getChildren(groups[0]);
    assert.strictEqual(children.length, 20);
    const first = provider.getTreeItem(children[0]);
    assert.strictEqual(first.label, tasks.list(boards.active()!.id)[0].title);
    assert.strictEqual(first.description, 'Not Mapped · Row 2');
    assert.ok(first.iconPath instanceof vscode.ThemeIcon);
    assert.strictEqual(first.collapsibleState, vscode.TreeItemCollapsibleState.None);
    assert.strictEqual(first.command?.command, COMMAND_IDS.openTask, 'click opens the task modal');
    assert.deepStrictEqual(first.command?.arguments, [children[0]]);
    assert.strictEqual(provider.getParent(children[0])?.kind, 'status');
    provider.dispose();
  });

  test('groups by status in workflow order and leaves out empty statuses', async () => {
    const { boards, tasks, provider } = setUp();
    const board = await boards.create('Sprint 12', 'vishal');
    await importTasks({ boards, tasks }, SAMPLE_CSV);
    const [a, b, c] = tasks.list(board.id);
    await tasks.update(board.id, a.id, { status: 'done' });
    await tasks.update(board.id, b.id, { status: 'mapped' });
    await tasks.update(board.id, c.id, { status: 'mapped' });

    const groups = provider.getChildren();
    assert.deepStrictEqual(
      groups.map((g) => labelOf(provider, g)),
      ['Not Mapped', 'Mapped', 'Done'],
    );
    assert.deepStrictEqual(
      provider.getChildren(groups[1]).map((n) => labelOf(provider, n)),
      [b.title, c.title],
    );
    assert.strictEqual(provider.getTreeItem(groups[0]).description, '17');
    provider.dispose();
  });

  test('shows the active board and refreshes when it changes', async () => {
    const { boards, tasks, provider } = setUp();
    let fired = 0;
    const sub = provider.onDidChangeTreeData(() => fired++);

    const first = await boards.create('Sprint 12', 'vishal');
    await importTasks({ boards, tasks }, SAMPLE_CSV);
    await boards.create('Sprint 13', 'vishal');
    assert.deepStrictEqual(provider.getChildren(), [], 'new board is active and empty');

    await boards.setActive(first.id);
    const groups = provider.getChildren() as StatusNode[];
    assert.strictEqual(groups[0].tasks.length, 20);
    assert.ok(fired >= 3, `expected refreshes, got ${fired}`);
    sub.dispose();
    provider.dispose();
  });

  test('refresh notifies the tree view', () => {
    const { provider } = setUp();
    let fired = 0;
    const sub = provider.onDidChangeTreeData(() => fired++);

    provider.refresh();

    assert.strictEqual(fired, 1);
    sub.dispose();
    provider.dispose();
  });

  test('a mapped task folds open to one entry per mapped file', async () => {
    const { provider, board, taskNode } = await setUpMapped([LOGIN, ROUTES]);
    const taskItem = provider.getTreeItem(taskNode);
    assert.strictEqual(taskItem.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    assert.strictEqual(
      taskItem.command?.command,
      COMMAND_IDS.openTask,
      'task click still opens the tab',
    );

    const targets = provider.getChildren(taskNode) as TargetNode[];
    assert.deepStrictEqual(
      targets.map((n) => [labelOf(provider, n), provider.getTreeItem(n).description]),
      [
        ['src/auth/login.ts', 'handleLogin · L12–40, L55'],
        ['src/routes.ts', 'Whole file'],
      ],
    );

    const item = provider.getTreeItem(targets[1]);
    assert.strictEqual(item.contextValue, TARGET_CONTEXT);
    assert.strictEqual(item.collapsibleState, vscode.TreeItemCollapsibleState.None);
    assert.strictEqual(item.id, `${board.id}/task/T-1/target/1`);
    assert.strictEqual(item.resourceUri?.path.endsWith('/sample/src/routes.ts'), true);
    assert.strictEqual(item.command?.command, COMMAND_IDS.openTarget, 'click opens the code');
    assert.deepStrictEqual(item.command?.arguments, [
      { boardId: board.id, taskId: 'T-1', targetIndex: 1 },
    ]);
    assert.deepStrictEqual(provider.getChildren(targets[0]), []);
    assert.strictEqual(provider.getParent(targets[0])?.kind, 'task');
    provider.dispose();
  });

  test('a task with no mapped files does not fold open', async () => {
    const { provider, taskNode } = await setUpMapped([]);
    assert.strictEqual(
      provider.getTreeItem(taskNode).collapsibleState,
      vscode.TreeItemCollapsibleState.None,
    );
    assert.deepStrictEqual(provider.getChildren(taskNode), []);
    provider.dispose();
  });

  test('refreshes when a mapping changes', async () => {
    const { provider, mappings, board } = await setUpMapped([LOGIN]);
    let fired = 0;
    const sub = provider.onDidChangeTreeData(() => fired++);
    await mappings.delete(board.id, 'T-1');
    assert.strictEqual(fired, 1);
    sub.dispose();
    provider.dispose();
  });

  test('clicking a file entry opens the code at its first mapped line', async () => {
    // The test window has `sample/` open, so its tasks.csv stands in for code.
    const { provider, boards, tasks, mappings, taskNode } = await setUpMapped([
      { path: 'tasks.csv', chunks: [{ startLine: 5, endLine: 7 }], confidence: 0.9, reason: '' },
    ]);
    const [targetNode] = provider.getChildren(taskNode);
    const [args] = provider.getTreeItem(targetNode).command!.arguments as [OpenTargetArgs];
    const chunkNavigator = new ChunkNavigator();
    try {
      assert.strictEqual(await openTarget({ boards, tasks, mappings, chunkNavigator }, args), true);
      const editor = vscode.window.activeTextEditor;
      assert.strictEqual(editor?.document.uri.path.split('/').pop(), 'tasks.csv');
      assert.strictEqual(editor.selection.active.line + 1, 5);
    } finally {
      chunkNavigator.dispose();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      provider.dispose();
    }
  });

  test('describeTargetLines', () => {
    assert.strictEqual(describeTargetLines(LOGIN), 'handleLogin · L12–40, L55');
    assert.strictEqual(describeTargetLines(ROUTES), 'Whole file');
  });

  test('groupByStatus keeps board order within a group', () => {
    const task = (id: string, status: 'mapped' | 'not_mapped') => ({
      id,
      boardId: 'b',
      title: id,
      sourceRow: 2,
      status,
      progress: 0,
    });
    const groups = groupByStatus('b', [
      task('1', 'mapped'),
      task('2', 'not_mapped'),
      task('3', 'mapped'),
    ]);
    assert.deepStrictEqual(
      groups.map((g) => [g.status, g.tasks.map((t) => t.id)]),
      [
        ['not_mapped', ['2']],
        ['mapped', ['1', '3']],
      ],
    );
  });
});
