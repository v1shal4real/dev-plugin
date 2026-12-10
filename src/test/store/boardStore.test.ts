import * as assert from 'assert';
import { BoardStore, boardNameProblem, cleanBoardName } from '../../store';
import { MemoryStorage } from '../helpers/memoryStorage';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

suite('Board store', () => {
  test('creates an empty board with the spec fields', async () => {
    const store = new BoardStore(new MemoryStorage());
    const before = Date.now();
    const board = await store.create('  Sprint   12 ', 'vishal');

    assert.match(board.id, UUID);
    assert.strictEqual(board.name, 'Sprint 12');
    assert.strictEqual(board.createdBy, 'vishal');
    assert.ok(Date.parse(board.createdAt) >= before - 1000, 'createdAt is a current ISO date');
    assert.strictEqual(new Date(board.createdAt).toISOString(), board.createdAt);
    assert.deepStrictEqual(board.taskIds, []);
    assert.deepStrictEqual(store.list(), [board]);
    assert.deepStrictEqual(store.get(board.id), board);
  });

  test('boards survive a reload', async () => {
    const storage = new MemoryStorage();
    const first = await new BoardStore(storage).create('Sprint 12', 'vishal');
    const second = await new BoardStore(storage).create('Sprint 13', 'vishal');

    const reloaded = new BoardStore(storage);
    assert.deepStrictEqual(reloaded.list(), [first, second]);
  });

  test('refuses empty, overlong and duplicate names', async () => {
    const store = new BoardStore(new MemoryStorage());
    await store.create('Sprint 12', 'vishal');

    await assert.rejects(store.create('   ', 'vishal'), /Enter a board name/);
    await assert.rejects(store.create('x'.repeat(81), 'vishal'), /80 characters or fewer/);
    await assert.rejects(store.create(' sprint  12', 'vishal'), /"sprint 12" already exists/);
    assert.strictEqual(store.list().length, 1);
  });

  test('ignores stored entries that are not boards', async () => {
    const storage = new MemoryStorage();
    await storage.update('taskMapper.boards', [
      { id: 'a', name: 'Good', createdBy: 'v', createdAt: '2026-12-10T00:00:00.000Z', taskIds: [] },
      { id: 'b', name: 'No task list', createdBy: 'v', createdAt: 'x' },
      'junk',
      null,
    ]);
    assert.deepStrictEqual(
      new BoardStore(storage).list().map((b) => b.name),
      ['Good'],
    );

    await storage.update('taskMapper.boards', { not: 'an array' });
    assert.deepStrictEqual(new BoardStore(storage).list(), []);
  });

  test('tells listeners when a board is added', async () => {
    const store = new BoardStore(new MemoryStorage());
    let changes = 0;
    store.onDidChange(() => changes++);
    await store.create('Sprint 12', 'vishal');
    await assert.rejects(store.create('Sprint 12', 'vishal'));
    assert.strictEqual(changes, 1);
    store.dispose();
  });

  test('name rules', () => {
    assert.strictEqual(cleanBoardName('\tQ1   launch\n'), 'Q1 launch');
    assert.strictEqual(boardNameProblem('x'.repeat(80), []), undefined);
    assert.strictEqual(boardNameProblem('Sprint 12', []), undefined);
  });

  test('the newest board is active until another is chosen', async () => {
    const storage = new MemoryStorage();
    const store = new BoardStore(storage);
    assert.strictEqual(store.active(), undefined);

    const first = await store.create('Sprint 12', 'vishal');
    const second = await store.create('Sprint 13', 'vishal');
    assert.strictEqual(store.active()?.id, second.id);

    await store.setActive(first.id);
    assert.strictEqual(new BoardStore(storage).active()?.id, first.id, 'survives a reload');
    await assert.rejects(store.setActive('missing'), /no work board/);
  });

  test('renames a board, checking the new name', async () => {
    const store = new BoardStore(new MemoryStorage());
    const board = await store.create('Sprint 12', 'vishal');
    await store.create('Sprint 13', 'vishal');

    assert.strictEqual((await store.rename(board.id, 'SPRINT 12 ')).name, 'SPRINT 12');
    await assert.rejects(store.rename(board.id, 'sprint 13'), /already exists/);
    assert.strictEqual(store.get(board.id)?.name, 'SPRINT 12');
  });

  test('deletes a board, and the active board moves on', async () => {
    const store = new BoardStore(new MemoryStorage());
    const first = await store.create('Sprint 12', 'vishal');
    const second = await store.create('Sprint 13', 'vishal');

    assert.strictEqual(await store.delete(second.id), true);
    assert.strictEqual(await store.delete(second.id), false);
    assert.deepStrictEqual(store.list(), [first]);
    assert.strictEqual(store.active()?.id, first.id);
  });
});
