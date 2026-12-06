import * as assert from 'assert';
import * as vscode from 'vscode';
import { COMMAND_IDS, CONFIG_SECTION, SETTING_KEYS } from '../../constants';
import { getRole, isLeader, onDidChangeRole } from '../../settings';

const config = () => vscode.workspace.getConfiguration(CONFIG_SECTION);

async function setRole(value: unknown): Promise<void> {
  await config().update(SETTING_KEYS.role, value, vscode.ConfigurationTarget.Global);
}

suite('Role setting', () => {
  teardown(() => setRole(undefined));

  test('defaults to developer', () => {
    assert.strictEqual(getRole(), 'developer');
    assert.strictEqual(isLeader(), false);
  });

  test('reads leader when set', async () => {
    await setRole('leader');
    assert.strictEqual(getRole(), 'leader');
    assert.strictEqual(isLeader(), true);
  });

  test('falls back to developer for an invalid value', async () => {
    await setRole('admin');
    assert.strictEqual(getRole(), 'developer');
  });

  test('notifies listeners when the role changes', async () => {
    const seen: string[] = [];
    const sub = onDidChangeRole((role) => seen.push(role));
    await setRole('leader');
    sub.dispose();
    assert.deepStrictEqual(seen, ['leader']);
  });

  test('Create Board is hidden from the palette unless leader', () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'task-mapper');
    const entries: { command: string; when?: string }[] =
      ext?.packageJSON.contributes.menus.commandPalette ?? [];
    const entry = entries.find((e) => e.command === COMMAND_IDS.createBoard);
    assert.strictEqual(entry?.when, `config.${CONFIG_SECTION}.${SETTING_KEYS.role} == leader`);
  });
});
