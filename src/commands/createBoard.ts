import * as vscode from 'vscode';
import { isLeader, openRoleSetting } from '../settings';

const OPEN_SETTINGS = 'Open Settings';

/**
 * Creates a work board from an imported task file. Leaders only.
 *
 * The command is already hidden from developers in the Command Palette;
 * this check also covers keybindings and other ways of running it.
 */
export async function createBoard(): Promise<void> {
  if (!isLeader()) {
    const choice = await vscode.window.showWarningMessage(
      'Only a leader can create a work board. You can change your role in Task Mapper settings.',
      OPEN_SETTINGS,
    );
    if (choice === OPEN_SETTINGS) {
      await openRoleSetting();
    }
    return;
  }

  // Board creation (import + parse) arrives in a later milestone.
  void vscode.window.showInformationMessage('Task Mapper: Create Board is coming soon.');
}
