import * as assert from 'assert';
import * as vscode from 'vscode';
import { createBoard } from '../../commands/createBoard';
import { CONFIG_SECTION, SETTING_KEYS } from '../../constants';
import { createLogger } from '../../logger';
import type { WorkBoard } from '../../models';
import { BoardStore } from '../../store';
import { MemoryStorage } from '../helpers/memoryStorage';

function setRole(role: string | undefined): Thenable<void> {
  return vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .update(SETTING_KEYS.role, role, vscode.ConfigurationTarget.Global);
}

/** Answers the name prompt with `answer` and records the boards it was shown. */
function answer(name: string | undefined) {
  const seen: (readonly WorkBoard[])[] = [];
  const ask = (existing: readonly WorkBoard[]) => {
    seen.push(existing);
    return Promise.resolve(name);
  };
  return { ask, seen };
}

suite('Create Board', () => {
  // Tests load the command from source, not the running extension's bundle, so its logger
  // needs creating. It is not disposed: VS Code shares one "Task Mapper" channel by name, and
  // closing it here would close the running extension's channel too.
  suiteSetup(() => {
    createLogger({ subscriptions: [] } as unknown as vscode.ExtensionContext);
  });
  teardown(() => setRole(undefined));

  test('a leader creates "Sprint 12" and it is still there after a reload', async () => {
    await setRole('leader');
    const storage = new MemoryStorage();

    const board = await createBoard(new BoardStore(storage), answer('Sprint 12').ask);

    assert.strictEqual(board?.name, 'Sprint 12');
    assert.deepStrictEqual(new BoardStore(storage).list(), [board]);
  });

  test('a developer is refused before being asked for a name', async () => {
    await setRole('developer');
    const store = new BoardStore(new MemoryStorage());
    const { ask, seen } = answer('Sprint 12');

    assert.strictEqual(await createBoard(store, ask), undefined);
    assert.strictEqual(seen.length, 0);
    assert.deepStrictEqual(store.list(), []);
  });

  test('cancelling or submitting an empty name creates nothing', async () => {
    await setRole('leader');
    const store = new BoardStore(new MemoryStorage());

    assert.strictEqual(await createBoard(store, answer(undefined).ask), undefined);
    assert.strictEqual(await createBoard(store, answer('   ').ask), undefined);
    assert.deepStrictEqual(store.list(), []);
  });

  test('the name prompt knows the existing boards, and a duplicate is refused', async () => {
    await setRole('leader');
    const store = new BoardStore(new MemoryStorage());
    const first = await createBoard(store, answer('Sprint 12').ask);
    const { ask, seen } = answer('SPRINT 12');

    assert.strictEqual(await createBoard(store, ask), undefined);
    assert.deepStrictEqual(seen, [[first]]);
    assert.strictEqual(store.list().length, 1);
  });
});
