import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { importTasks } from '../../commands/importTasks';
import { COMMAND_IDS } from '../../constants';
import { BoardStore, TaskStore } from '../../store';
import { TaskTreeProvider, groupByStatus } from '../../views';
import type { StatusNode, TaskTreeNode } from '../../views';
import { useTestLogger } from '../helpers/logger';
import { MemoryStorage } from '../helpers/memoryStorage';

const SAMPLE_CSV = vscode.Uri.file(path.resolve(__dirname, '../../../sample/tasks.csv'));

function setUp() {
  const storage = new MemoryStorage();
  const boards = new BoardStore(storage);
  const tasks = new TaskStore(storage, boards);
  const provider = new TaskTreeProvider({ boards, tasks });
  return { boards, tasks, provider };
}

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
