import * as assert from 'assert';
import type { ParsedTask } from '../../parser';
import { BoardStore, TaskStore } from '../../store';
import { MemoryStorage } from '../helpers/memoryStorage';

async function setUp() {
  const storage = new MemoryStorage();
  const boards = new BoardStore(storage);
  const tasks = new TaskStore(storage, boards);
  const sprint12 = await boards.create('Sprint 12', 'vishal');
  const sprint13 = await boards.create('Sprint 13', 'vishal');
  return { storage, boards, tasks, sprint12, sprint13 };
}

const rows: ParsedTask[] = [
  {
    sourceRow: 2,
    sourceId: 'TM-1',
    title: 'Add rate limiting',
    expectedOutcome: '429 after 5 attempts',
    acceptanceCriteria: 'Returns 429; counter resets',
    notes: 'Use Redis',
  },
  { sourceRow: 3, sourceId: 'TM-2', title: 'Show last login' },
];

suite('Task store', () => {
  test('imported rows become tasks on the board', async () => {
    const { boards, tasks, sprint12 } = await setUp();
    const outcome = await tasks.importTasks(sprint12.id, rows);

    assert.deepStrictEqual(outcome, { added: 2, updated: 0, unchanged: 0, notInFile: 0 });
    assert.deepStrictEqual(tasks.list(sprint12.id), [
      {
        id: 'TM-1',
        boardId: sprint12.id,
        title: 'Add rate limiting',
        sourceRow: 2,
        status: 'not_mapped',
        progress: 0,
        expectedOutcome: '429 after 5 attempts',
        acceptanceCriteria: ['Returns 429', 'counter resets'],
        notes: 'Use Redis',
      },
      {
        id: 'TM-2',
        boardId: sprint12.id,
        title: 'Show last login',
        sourceRow: 3,
        status: 'not_mapped',
        progress: 0,
      },
    ]);
    assert.deepStrictEqual(boards.get(sprint12.id)?.taskIds, ['TM-1', 'TM-2']);
  });

  test('tasks survive a reload', async () => {
    const { storage, tasks, sprint12 } = await setUp();
    await tasks.importTasks(sprint12.id, rows);

    const reloaded = new TaskStore(storage, new BoardStore(storage));
    assert.deepStrictEqual(reloaded.list(sprint12.id), tasks.list(sprint12.id));
    assert.strictEqual(reloaded.list(sprint12.id).length, 2);
  });

  test('each board keeps its own tasks', async () => {
    const { tasks, sprint12, sprint13 } = await setUp();
    await tasks.importTasks(sprint12.id, rows);
    await tasks.importTasks(sprint13.id, [{ sourceRow: 2, sourceId: 'TM-1', title: 'Other' }]);

    assert.deepStrictEqual(
      tasks.list(sprint12.id).map((t) => t.title),
      ['Add rate limiting', 'Show last login'],
    );
    assert.deepStrictEqual(
      tasks.list(sprint13.id).map((t) => t.title),
      ['Other'],
    );
  });

  test('re-importing updates matching tasks and keeps their progress', async () => {
    const { tasks, sprint12 } = await setUp();
    await tasks.importTasks(sprint12.id, rows);
    await tasks.update(sprint12.id, 'TM-1', { status: 'in_development', progress: 40 });

    const outcome = await tasks.importTasks(sprint12.id, [
      { sourceRow: 2, sourceId: 'TM-3', title: 'New task' },
      { sourceRow: 3, sourceId: 'TM-1', title: 'Add rate limiting', notes: 'Use Redis' },
    ]);

    assert.deepStrictEqual(outcome, { added: 1, updated: 1, unchanged: 0, notInFile: 1 });
    const [added, updated, kept] = tasks.list(sprint12.id);
    assert.strictEqual(added.id, 'TM-3');
    assert.deepStrictEqual(updated, {
      id: 'TM-1',
      boardId: sprint12.id,
      title: 'Add rate limiting',
      sourceRow: 3,
      status: 'in_development',
      progress: 40,
      notes: 'Use Redis',
    });
    assert.strictEqual(kept.id, 'TM-2', 'a task missing from the file is kept, last');
  });

  test('re-importing the same file changes nothing', async () => {
    const { tasks, sprint12 } = await setUp();
    await tasks.importTasks(sprint12.id, rows);
    const before = tasks.list(sprint12.id);

    const outcome = await tasks.importTasks(sprint12.id, rows);
    assert.deepStrictEqual(outcome, { added: 0, updated: 0, unchanged: 2, notInFile: 0 });
    assert.deepStrictEqual(tasks.list(sprint12.id), before);
  });

  test('updates a task and checks the new values', async () => {
    const { tasks, sprint12 } = await setUp();
    await tasks.importTasks(sprint12.id, rows);

    const updated = await tasks.update(sprint12.id, 'TM-2', { assignee: 'priya', progress: 100 });
    assert.strictEqual(updated.assignee, 'priya');
    assert.deepStrictEqual(tasks.get(sprint12.id, 'TM-2'), updated);

    await assert.rejects(tasks.update(sprint12.id, 'TM-2', { progress: 101 }), /0 and 100/);
    await assert.rejects(tasks.update(sprint12.id, 'TM-2', { title: '  ' }), /needs a title/);
    await assert.rejects(tasks.update(sprint12.id, 'nope', { progress: 1 }), /no task nope/);
  });

  test('deletes a task and updates the board', async () => {
    const { boards, tasks, sprint12 } = await setUp();
    await tasks.importTasks(sprint12.id, rows);

    assert.strictEqual(await tasks.delete(sprint12.id, 'TM-1'), true);
    assert.strictEqual(await tasks.delete(sprint12.id, 'TM-1'), false);
    assert.deepStrictEqual(boards.get(sprint12.id)?.taskIds, ['TM-2']);
  });

  test('refuses boards that do not exist', async () => {
    const { tasks } = await setUp();
    await assert.rejects(tasks.importTasks('missing', rows), /no work board/);
  });

  test('deleting a board deletes its tasks', async () => {
    const { boards, tasks, sprint12 } = await setUp();
    await tasks.importTasks(sprint12.id, rows);
    await boards.delete(sprint12.id);
    assert.deepStrictEqual(tasks.list(sprint12.id), []);
  });

  test('tells listeners which board changed', async () => {
    const { tasks, sprint13 } = await setUp();
    const seen: string[] = [];
    tasks.onDidChange((id) => seen.push(id));
    await tasks.importTasks(sprint13.id, rows);
    assert.deepStrictEqual(seen, [sprint13.id]);
  });
});
