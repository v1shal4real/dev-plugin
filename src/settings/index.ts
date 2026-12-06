/**
 * Settings
 *
 * Typed access to the user's `taskMapper.*` VS Code settings.
 */
import * as vscode from 'vscode';
import { CONFIG_SECTION, SETTING_KEYS } from '../constants';
import { DEFAULT_ROLE, isRole } from '../models';
import type { Role } from '../models';

const ROLE_SETTING = `${CONFIG_SECTION}.${SETTING_KEYS.role}`;

/** The user's role. Falls back to developer if the setting is missing or invalid. */
export function getRole(): Role {
  const value = vscode.workspace.getConfiguration(CONFIG_SECTION).get<unknown>(SETTING_KEYS.role);
  return isRole(value) ? value : DEFAULT_ROLE;
}

export function isLeader(): boolean {
  return getRole() === 'leader';
}

/** Calls `listener` with the new role whenever the role setting changes. */
export function onDidChangeRole(listener: (role: Role) => void): vscode.Disposable {
  return vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration(ROLE_SETTING)) {
      listener(getRole());
    }
  });
}

/** Opens the Settings editor filtered to the role setting. */
export async function openRoleSetting(): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.openSettings', ROLE_SETTING);
}
