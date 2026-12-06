import * as assert from 'assert';
import * as vscode from 'vscode';

suite('Task Mapper activation', () => {
  test('extension activates', async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'task-mapper');
    assert.ok(ext, 'extension should be installed in the test host');
    await ext.activate();
    assert.strictEqual(ext.isActive, true);
  });
});
