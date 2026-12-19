import * as assert from 'assert';
import * as vscode from 'vscode';
import { openTask } from '../../commands/openTask';
import type { PickOne } from '../../commands/quickPick';
import { COMMAND_IDS } from '../../constants';
import type { TaskMapping } from '../../models';
import { BoardStore, MappingStore, TaskStore } from '../../store';
import { TASK_MODAL_VIEW_TYPE, TaskModal } from '../../views';
import type { OpenTargetArgs } from '../../views';
import { useTestLogger } from '../helpers/logger';
import { MemoryStorage } from '../helpers/memoryStorage';

const EXTENSION_URI = vscode.Uri.file(__dirname);

function mappingFor(taskId: string, brief: string): TaskMapping {
  return {
    taskId,
    brief,
    targets: [
      {
        path: 'src/auth/login.ts',
        symbol: 'handleLogin',
        chunks: [{ startLine: 42, endLine: 88 }],
        confidence: 0.9,
        reason: 'The login handler.',
      },
    ],
    newCode: [],
    mappedAt: '2026-12-18T05:00:00.000Z',
    indexVersion: 1,
  };
}

async function setUp() {
  const storage = new MemoryStorage();
  const boards = new BoardStore(storage);
  const tasks = new TaskStore(storage, boards);
  const mappings = new MappingStore(storage);
  const board = await boards.create('Sprint 4', 'vishal');
  await tasks.importTasks(board.id, [
    {
      sourceId: 'T-1',
      title: 'Add rate limiting',
      acceptanceCriteria: 'Returns 429',
      sourceRow: 2,
    },
    { sourceId: 'T-2', title: 'Show last login', sourceRow: 3 },
  ]);
  const ran: { command: string; args: unknown[] }[] = [];
  const modal = new TaskModal({ boards, tasks, mappings }, EXTENSION_URI, (command, ...args) => {
    ran.push({ command, args });
    return Promise.resolve();
  });
  return { boards, tasks, mappings, board, modal, ran };
}

/** Lets change events reach the modal. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

suite('Task modal', () => {
  useTestLogger();

  teardown(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('opens a webview tab with the task, and reuses it when opened again', async () => {
    const { board, modal } = await setUp();

    assert.strictEqual(modal.show(board.id, 'T-1'), true);
    const panel = modal.panelFor(board.id, 'T-1');
    assert.ok(panel);
    assert.strictEqual(panel.viewType, TASK_MODAL_VIEW_TYPE);
    assert.strictEqual(panel.title, 'Add rate limiting');
    assert.ok(panel.webview.options.enableScripts);
    assert.deepStrictEqual(panel.webview.options.localResourceRoots, []);
    assert.ok(panel.webview.html.includes('<h1>Add rate limiting</h1>'));
    assert.ok(panel.webview.html.includes('Not mapped yet.'));

    assert.strictEqual(modal.show(board.id, 'T-1'), true);
    assert.strictEqual(modal.openCount, 1, 'same task, same tab');
    modal.show(board.id, 'T-2');
    assert.strictEqual(modal.openCount, 2, 'each task has its own tab');
    modal.dispose();
    assert.strictEqual(modal.openCount, 0);
  });

  test('says no for a task or board that does not exist', async () => {
    const { board, modal } = await setUp();
    assert.strictEqual(modal.show(board.id, 'nope'), false);
    assert.strictEqual(modal.show('no-board', 'T-1'), false);
    assert.strictEqual(modal.openCount, 0);
    modal.dispose();
  });

  test('redraws when the task or its mapping changes', async () => {
    const { board, tasks, mappings, modal } = await setUp();
    modal.show(board.id, 'T-1');
    const panel = modal.panelFor(board.id, 'T-1')!;

    await mappings.save(board.id, [mappingFor('T-1', 'Wrap handleLogin with a limiter.')]);
    await settle();
    assert.ok(panel.webview.html.includes('Wrap handleLogin with a limiter.'));
    assert.ok(panel.webview.html.includes('src/auth/login.ts'));

    await tasks.update(board.id, 'T-1', {
      title: 'Add rate limiting to login',
      status: 'in_development',
      progress: 40,
    });
    await settle();
    assert.strictEqual(panel.title, 'Add rate limiting to login');
    assert.ok(panel.webview.html.includes('In Development'));
    assert.ok(panel.webview.html.includes('value="40"'));
    modal.dispose();
  });

  test('closes when its task or board is removed', async () => {
    const { boards, tasks, board, modal } = await setUp();
    modal.show(board.id, 'T-1');
    modal.show(board.id, 'T-2');

    await tasks.delete(board.id, 'T-1');
    await settle();
    assert.strictEqual(modal.panelFor(board.id, 'T-1'), undefined);
    assert.strictEqual(modal.openCount, 1);

    await boards.delete(board.id);
    await settle();
    assert.strictEqual(modal.openCount, 0);
    modal.dispose();
  });

  test('Open runs Open Target for that target; Map runs Map Tasks for the task', async () => {
    const { board, tasks, mappings, modal, ran } = await setUp();
    await mappings.save(board.id, [mappingFor('T-1', 'Brief.')]);

    await modal.handleMessage(board.id, 'T-1', { type: 'openTarget', index: 0 });
    await modal.handleMessage(board.id, 'T-1', { type: 'mapTask' });

    const expected: OpenTargetArgs = { boardId: board.id, taskId: 'T-1', targetIndex: 0 };
    assert.deepStrictEqual(ran, [
      { command: COMMAND_IDS.openTarget, args: [expected] },
      { command: COMMAND_IDS.mapTasks, args: [{ kind: 'task', task: tasks.get(board.id, 'T-1') }] },
    ]);
    modal.dispose();
  });

  test('ignores unexpected messages and targets that do not exist', async () => {
    const { board, modal, ran } = await setUp();
    await modal.handleMessage(board.id, 'T-1', { type: 'openTarget', index: 0 });
    await modal.handleMessage(board.id, 'T-1', { type: 'runCommand', command: 'x' });
    await modal.handleMessage(board.id, 'gone', { type: 'mapTask' });
    assert.deepStrictEqual(ran, []);
    modal.dispose();
  });
});

suite('Open Task command', () => {
  useTestLogger();

  teardown(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('opens the task clicked in the sidebar', async () => {
    const { boards, tasks, board, modal } = await setUp();
    const task = tasks.get(board.id, 'T-2')!;
    assert.strictEqual(
      await openTask({ boards, tasks, taskModal: modal }, { kind: 'task', task }),
      true,
    );
    assert.ok(modal.panelFor(board.id, 'T-2'));
    modal.dispose();
  });

  test('opens a task by ID on the active board', async () => {
    const { boards, tasks, board, modal } = await setUp();
    assert.strictEqual(await openTask({ boards, tasks, taskModal: modal }, 'T-1'), true);
    assert.ok(modal.panelFor(board.id, 'T-1'));
    assert.strictEqual(await openTask({ boards, tasks, taskModal: modal }, 'nope'), false);
    modal.dispose();
  });

  test('from the palette, asks which task and opens it', async () => {
    const { boards, tasks, board, modal } = await setUp();
    const offered: string[] = [];
    const pick: PickOne = (items) => {
      offered.push(...items.map((item) => `${item.label} | ${item.description}`));
      return Promise.resolve(items[1]);
    };

    assert.strictEqual(await openTask({ boards, tasks, taskModal: modal }, undefined, pick), true);
    assert.deepStrictEqual(offered, [
      'Add rate limiting | T-1 · Not Mapped',
      'Show last login | T-2 · Not Mapped',
    ]);
    assert.ok(modal.panelFor(board.id, 'T-2'));

    const cancel: PickOne = () => Promise.resolve(undefined);
    assert.strictEqual(
      await openTask({ boards, tasks, taskModal: modal }, undefined, cancel),
      false,
    );
    modal.dispose();
  });

  test('with no board, just says so', async () => {
    const storage = new MemoryStorage();
    const boards = new BoardStore(storage);
    const tasks = new TaskStore(storage, boards);
    const modal = new TaskModal(
      { boards, tasks, mappings: new MappingStore(storage) },
      EXTENSION_URI,
    );
    assert.strictEqual(await openTask({ boards, tasks, taskModal: modal }), false);
    modal.dispose();
  });
});
