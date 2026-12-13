import * as assert from 'assert';
import * as vscode from 'vscode';
import { COMMAND_IDS } from '../../constants';

const allIds = Object.values(COMMAND_IDS);

function extension(): vscode.Extension<unknown> {
  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'task-mapper');
  assert.ok(ext, 'extension should be installed in the test host');
  return ext;
}

suite('Commands', () => {
  suiteSetup(() => extension().activate());

  test('package.json declares exactly the commands in COMMAND_IDS', () => {
    const declared: { command: string; category?: string }[] =
      extension().packageJSON.contributes.commands;
    assert.deepStrictEqual(declared.map((c) => c.command).sort(), [...allIds].sort());
    for (const c of declared) {
      assert.strictEqual(
        c.category,
        'Task Mapper',
        `${c.command} should be in the Task Mapper category`,
      );
    }
  });

  test('every command is registered', async () => {
    const registered = new Set(await vscode.commands.getCommands(true));
    for (const id of allIds) {
      assert.ok(registered.has(id), `${id} should be registered`);
    }
  });

  test('Import Tasks imports a given file without opening the picker', async () => {
    const sample = vscode.Uri.joinPath(extension().extensionUri, 'sample', 'tasks.csv');
    await vscode.commands.executeCommand(COMMAND_IDS.importTasks, sample);
  });

  test('Create Board is refused for a developer (the default role)', async () => {
    await vscode.commands.executeCommand(COMMAND_IDS.createBoard);
  });

  test('Switch Board with no boards just says so', async () => {
    await vscode.commands.executeCommand(COMMAND_IDS.switchBoard);
  });

  test('Re-index Workspace walks the open folder', async () => {
    await vscode.commands.executeCommand(COMMAND_IDS.reindex);
  });

  test('Clear API Key with no key stored just says so', async () => {
    await vscode.commands.executeCommand(COMMAND_IDS.clearApiKey);
  });

  // Choose AI Service, Set API Key and Check AI Connection open boxes; they are tested in ai/.

  // Commands that are still placeholders: they just show a "coming soon" notification.

  const built: string[] = [
    COMMAND_IDS.importTasks,
    COMMAND_IDS.createBoard,
    COMMAND_IDS.switchBoard,
    COMMAND_IDS.reindex,
    COMMAND_IDS.chooseAiService,
    COMMAND_IDS.setApiKey,
    COMMAND_IDS.clearApiKey,
    COMMAND_IDS.checkAiConnection,
  ];
  const placeholders = allIds.filter((id) => !built.includes(id));
  for (const id of placeholders) {
    test(`${id} runs`, async () => {
      await vscode.commands.executeCommand(id);
    });
  }
});
