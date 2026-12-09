import * as assert from 'assert';
import * as vscode from 'vscode';
import { COMMAND_IDS, CONFIG_SECTION, SETTING_KEYS } from '../../constants';

const allIds = Object.values(COMMAND_IDS);

function extension(): vscode.Extension<unknown> {
  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'task-mapper');
  assert.ok(ext, 'extension should be installed in the test host');
  return ext;
}

suite('Commands', () => {
  suiteSetup(async () => {
    await extension().activate();
    // Run as leader so Create Board takes its normal path instead of waiting on a warning.
    await vscode.workspace
      .getConfiguration(CONFIG_SECTION)
      .update(SETTING_KEYS.role, 'leader', vscode.ConfigurationTarget.Global);
  });

  suiteTeardown(() =>
    vscode.workspace
      .getConfiguration(CONFIG_SECTION)
      .update(SETTING_KEYS.role, undefined, vscode.ConfigurationTarget.Global),
  );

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

  // Commands that are still placeholders: they just show a "coming soon" notification.
  const placeholders = allIds.filter((id) => id !== COMMAND_IDS.importTasks);
  for (const id of placeholders) {
    test(`${id} runs`, async () => {
      await vscode.commands.executeCommand(id);
    });
  }
});
