import * as assert from 'assert';
import * as vscode from 'vscode';
import { VIEW_CONTAINER_ID, VIEW_IDS } from '../constants';

suite('Task Mapper activation', () => {
  test('extension activates', async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'task-mapper');
    assert.ok(ext, 'extension should be installed in the test host');
    await ext.activate();
    assert.strictEqual(ext.isActive, true);
  });

  test('Task Mapper sidebar opens', async () => {
    await vscode.commands.executeCommand(`workbench.view.extension.${VIEW_CONTAINER_ID}`);
    await vscode.commands.executeCommand(`${VIEW_IDS.tasks}.focus`);
  });
});
