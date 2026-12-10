import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { importTasks } from '../../commands/importTasks';
import { switchBoard } from '../../commands/switchBoard';
import type { PickOne } from '../../commands/quickPick';
import { BoardStore, TaskStore } from '../../store';
import { useTestLogger } from '../helpers/logger';
import { MemoryStorage } from '../helpers/memoryStorage';

const SAMPLE_CSV = vscode.Uri.file(path.resolve(__dirname, '../../../sample/tasks.csv'));

function stores(storage = new MemoryStorage()) {
  const boards = new BoardStore(storage);
  return { storage, boards, tasks: new TaskStore(storage, boards) };
}

/** Writes a small CSV to a temporary folder and returns its URI. */
function tempCsv(content: string): vscode.Uri {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-mapper-'));
  const file = path.join(dir, 'tasks.csv');
  fs.writeFileSync(file, content);
  return vscode.Uri.file(file);
}

/** Picks the item whose label is `label`, and records the labels offered. */
function choose(label: string | undefined) {
  const offered: { label: string; description?: string }[] = [];
  const pick: PickOne = (items) => {
    offered.push(...items.map(({ label: l, description }) => ({ label: l, description })));
    return Promise.resolve(items.find((item) => item.label === label));
  };
  return { pick, offered };
}

suite('Boards: import and switch', () => {
  useTestLogger();

  test('switching boards shows the right tasks, before and after a reload', async () => {
    const { storage, boards, tasks } = stores();
    const sprint12 = await boards.create('Sprint 12', 'vishal');
    await importTasks({ boards, tasks }, SAMPLE_CSV);

    const sprint13 = await boards.create('Sprint 13', 'vishal');
    await importTasks({ boards, tasks }, tempCsv('Title\nOnly task on Sprint 13\n'));

    // After a reload, a fresh store reads the same storage.
    const reloaded = stores(storage);
    assert.strictEqual(reloaded.boards.active()?.id, sprint13.id);
    assert.deepStrictEqual(
      reloaded.tasks.list(sprint13.id).map((t) => t.title),
      ['Only task on Sprint 13'],
    );

    const { pick, offered } = choose('Sprint 12');
    const chosen = await switchBoard(reloaded, pick);

    assert.strictEqual(chosen?.id, sprint12.id);
    assert.deepStrictEqual(offered, [
      { label: 'Sprint 13', description: '1 task · active' },
      { label: 'Sprint 12', description: '20 tasks' },
    ]);
    const active = reloaded.boards.active();
    assert.strictEqual(active?.id, sprint12.id);
    assert.strictEqual(reloaded.tasks.list(sprint12.id).length, 20);
    assert.strictEqual(reloaded.tasks.list(sprint12.id)[0].id, 'TM-1');
  });

  test('imports into a given board instead of the active one', async () => {
    const { boards, tasks } = stores();
    const first = await boards.create('Sprint 12', 'vishal');
    await boards.create('Sprint 13', 'vishal');

    await importTasks({ boards, tasks }, SAMPLE_CSV, first.id);
    assert.strictEqual(tasks.list(first.id).length, 20);
  });

  test('importing with no board saves nothing', async () => {
    const { boards, tasks, storage } = stores();
    await importTasks({ boards, tasks }, SAMPLE_CSV);
    assert.deepStrictEqual(storage.keys(), []);
  });

  test('choosing the active board again, or cancelling, changes nothing', async () => {
    const { boards, tasks } = stores();
    await boards.create('Sprint 12', 'vishal');

    assert.strictEqual(await switchBoard({ boards, tasks }, choose('Sprint 12').pick), undefined);
    assert.strictEqual(await switchBoard({ boards, tasks }, choose(undefined).pick), undefined);
  });

  test('with no boards there is nothing to choose', async () => {
    const { boards, tasks } = stores();
    const { pick, offered } = choose('anything');
    assert.strictEqual(await switchBoard({ boards, tasks }, pick), undefined);
    assert.deepStrictEqual(offered, []);
  });
});
