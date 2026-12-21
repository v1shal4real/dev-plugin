import * as assert from 'assert';
import * as vscode from 'vscode';
import { changeStatus } from '../../commands/changeStatus';
import type { PickOne } from '../../commands/quickPick';
import { COMMAND_IDS } from '../../constants';
import { TASK_STATUSES, TRANSITIONS, TRANSITION_IDS, transitionsFrom } from '../../models';
import type { TaskStatus, TransitionId } from '../../models';
import { BoardStore, MappingStore, TaskStore } from '../../store';
import { TASK_CONTEXT_PREFIX, TaskModal, TaskTreeProvider } from '../../views';
import type { StatusNode, TaskNode } from '../../views';
import { useTestLogger } from '../helpers/logger';
import { MemoryStorage } from '../helpers/memoryStorage';

async function setUp() {
  const storage = new MemoryStorage();
  const boards = new BoardStore(storage);
  const tasks = new TaskStore(storage, boards);
  const mappings = new MappingStore(storage);
  const board = await boards.create('Sprint 4', 'vishal');
  await tasks.importTasks(board.id, [
    { sourceId: 'T-1', title: 'Add rate limiting', sourceRow: 2 },
    { sourceId: 'T-2', title: 'Show last login', sourceRow: 3 },
    { sourceId: 'T-3', title: 'Fix CSV export', sourceRow: 4 },
  ]);
  const status = (taskId: string) => tasks.get(board.id, taskId)?.status;
  const setStatus = (taskId: string, value: TaskStatus) =>
    tasks.update(board.id, taskId, { status: value });
  return { boards, tasks, mappings, board, status, setStatus };
}

/** Lets change events reach listeners. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

suite('Status workflow', () => {
  test('each status offers the moves of the base workflow', () => {
    const offered = (s: TaskStatus) => transitionsFrom(s).map((t) => t.id);
    assert.deepStrictEqual(offered('to_do'), ['startWork']);
    assert.deepStrictEqual(offered('mapped'), ['startWork']);
    assert.deepStrictEqual(offered('not_mapped'), ['startWork']);
    assert.deepStrictEqual(offered('in_development'), ['submitForReview']);
    assert.deepStrictEqual(offered('in_review'), ['approve', 'requestChanges']);
    assert.deepStrictEqual(offered('done'), []);
    assert.deepStrictEqual(offered('mapping'), [], 'not while the AI is mapping it');
    assert.deepStrictEqual(
      TRANSITION_IDS.map((id) => [TRANSITIONS[id].label, TRANSITIONS[id].to]),
      [
        ['Start Work', 'in_development'],
        ['Submit for Review', 'in_review'],
        ['Approve', 'done'],
        ['Request Changes', 'in_development'],
      ],
    );
  });

  test('the sidebar right-click menu offers each move in the same statuses as the code', () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'task-mapper');
    const menu: { command: string; when: string }[] =
      ext!.packageJSON.contributes.menus['view/item/context'];
    for (const id of TRANSITION_IDS) {
      const entry = menu.find((m) => m.command === COMMAND_IDS[id]);
      assert.ok(entry, `${id} is in the menu`);
      const pattern = new RegExp(entry.when.match(/viewItem =~ \/(.*)\/$/)![1]);
      const shownFor = TASK_STATUSES.filter((s) => pattern.test(`${TASK_CONTEXT_PREFIX}${s}`));
      assert.deepStrictEqual(shownFor, [...TRANSITIONS[id].from].sort(byOrder), id);
    }
  });
});

const byOrder = (a: TaskStatus, b: TaskStatus) =>
  TASK_STATUSES.indexOf(a) - TASK_STATUSES.indexOf(b);

suite('Status transition commands', () => {
  useTestLogger();

  test('a task goes through the whole workflow, and back from review', async () => {
    const { boards, tasks, board, status, setStatus } = await setUp();
    await setStatus('T-1', 'mapped');
    const services = { boards, tasks };
    const target = { boardId: board.id, taskId: 'T-1' };
    const steps: [TransitionId, TaskStatus][] = [
      ['startWork', 'in_development'],
      ['submitForReview', 'in_review'],
      ['requestChanges', 'in_development'],
      ['submitForReview', 'in_review'],
      ['approve', 'done'],
    ];
    for (const [id, expected] of steps) {
      const updated = await changeStatus(services, id, target);
      assert.strictEqual(updated?.status, expected, id);
      assert.strictEqual(status('T-1'), expected);
    }
  });

  test('a move the status does not allow changes nothing', async () => {
    const { boards, tasks, board, status, setStatus } = await setUp();
    await setStatus('T-1', 'mapped');
    const target = { boardId: board.id, taskId: 'T-1' };
    assert.strictEqual(await changeStatus({ boards, tasks }, 'approve', target), undefined);
    assert.strictEqual(await changeStatus({ boards, tasks }, 'submitForReview', target), undefined);
    assert.strictEqual(status('T-1'), 'mapped');

    await setStatus('T-1', 'mapping');
    assert.strictEqual(await changeStatus({ boards, tasks }, 'startWork', target), undefined);
    assert.strictEqual(status('T-1'), 'mapping');
  });

  test('a sidebar task is read again, so an out-of-date node cannot skip a step', async () => {
    const { boards, tasks, board, status, setStatus } = await setUp();
    const node: TaskNode = { kind: 'task', task: tasks.get(board.id, 'T-1')! };
    await setStatus('T-1', 'done');
    assert.strictEqual(await changeStatus({ boards, tasks }, 'startWork', node), undefined);
    assert.strictEqual(status('T-1'), 'done');
  });

  test('the sidebar moves the task to its new status group and menu', async () => {
    const { boards, tasks, mappings, board, setStatus } = await setUp();
    await setStatus('T-2', 'in_development');
    const tree = new TaskTreeProvider({ boards, tasks, mappings });
    const groupOf = (taskId: string) =>
      (tree.getChildren() as StatusNode[]).find((g) => g.tasks.some((t) => t.id === taskId))
        ?.status;

    await changeStatus({ boards, tasks }, 'submitForReview', 'T-2');

    assert.strictEqual(groupOf('T-2'), 'in_review');
    const node: TaskNode = { kind: 'task', task: tasks.get(board.id, 'T-2')! };
    const item = tree.getTreeItem(node);
    assert.strictEqual(item.description, 'In Review · Row 3');
    assert.strictEqual(item.contextValue, 'taskMapper.task.in_review');
    tree.dispose();
  });

  test('from the palette, offers only tasks the move applies to', async () => {
    const { boards, tasks, status, setStatus } = await setUp();
    await setStatus('T-1', 'in_review');
    await setStatus('T-2', 'in_review');
    await setStatus('T-3', 'in_development');
    const offered: string[] = [];
    const pick: PickOne = (items) => {
      offered.push(...items.map((i) => `${i.label} | ${i.description}`));
      return Promise.resolve(items[1]);
    };

    await changeStatus({ boards, tasks }, 'approve', undefined, pick);
    assert.deepStrictEqual(offered, [
      'Add rate limiting | T-1 · In Review',
      'Show last login | T-2 · In Review',
    ]);
    assert.strictEqual(status('T-2'), 'done');

    const cancel: PickOne = () => Promise.resolve(undefined);
    assert.strictEqual(
      await changeStatus({ boards, tasks }, 'approve', undefined, cancel),
      undefined,
    );
    assert.strictEqual(status('T-1'), 'in_review');
  });

  test('with nothing to move, or no board, it just says so', async () => {
    const { boards, tasks } = await setUp();
    const never: PickOne = () => assert.fail('should not ask');
    assert.strictEqual(
      await changeStatus({ boards, tasks }, 'approve', undefined, never),
      undefined,
    );

    const storage = new MemoryStorage();
    const empty = new BoardStore(storage);
    const noTasks = new TaskStore(storage, empty);
    assert.strictEqual(
      await changeStatus({ boards: empty, tasks: noTasks }, 'startWork', undefined, never),
      undefined,
    );
  });

  test('the task modal buttons move the task, and the modal shows the new status', async () => {
    const { boards, tasks, mappings, board, status, setStatus } = await setUp();
    await setStatus('T-1', 'mapped');
    const ids = Object.fromEntries(TRANSITION_IDS.map((id) => [COMMAND_IDS[id], id]));
    const modal = new TaskModal(
      { boards, tasks, mappings },
      vscode.Uri.file(__dirname),
      (command, target) =>
        changeStatus(
          { boards, tasks },
          ids[command],
          target as { boardId: string; taskId: string },
        ),
    );
    modal.show(board.id, 'T-1');
    const html = () => modal.panelFor(board.id, 'T-1')!.webview.html;
    assert.ok(html().includes('data-transition="startWork"'));

    await modal.handleMessage(board.id, 'T-1', { type: 'transition', id: 'startWork' });
    await settle();
    assert.strictEqual(status('T-1'), 'in_development');
    assert.ok(html().includes('<span class="lozenge blue">In Development</span>'));
    assert.ok(html().includes('data-transition="submitForReview"'));
    assert.ok(!html().includes('data-transition="startWork"'));

    // A button from an older page, for a move no longer open, is ignored.
    await modal.handleMessage(board.id, 'T-1', { type: 'transition', id: 'startWork' });
    await modal.handleMessage(board.id, 'T-1', { type: 'transition', id: 'approve' });
    assert.strictEqual(status('T-1'), 'in_development');
    modal.dispose();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });
});
