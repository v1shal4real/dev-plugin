import { userInfo } from 'os';
import * as vscode from 'vscode';
import { getLogger } from '../logger';
import { MAX_BOARD_NAME_LENGTH } from '../models';
import type { WorkBoard } from '../models';
import { isLeader } from '../settings';
import { boardNameProblem } from '../store';
import type { BoardStore } from '../store';

/** Wording from the spec (UC1, edge cases). */
export const LEADER_ONLY_MESSAGE =
  'Only a leader can create work boards. Ask your team lead to create one.';

export const NO_FOLDER_MESSAGE =
  'Open a folder first. Work boards are saved with the workspace they belong to.';

/** Asks for a board name. Resolves to undefined if the user cancels. */
export type AskBoardName = (existing: readonly WorkBoard[]) => Thenable<string | undefined>;

const askBoardName: AskBoardName = (existing) =>
  vscode.window.showInputBox({
    title: 'Create Work Board',
    prompt: `Name the board, e.g. after a sprint or milestone (up to ${MAX_BOARD_NAME_LENGTH} characters).`,
    placeHolder: 'Sprint 12',
    ignoreFocusOut: true,
    // An empty box is not flagged while typing; submitting it just cancels.
    validateInput: (value) => (value.trim() ? boardNameProblem(value, existing) : undefined),
  });

function currentUser(): string {
  try {
    return userInfo().username;
  } catch {
    return 'unknown';
  }
}

/**
 * Creates a named work board, makes it active and then calls `onCreated`
 * (the command uses it to import tasks into the new board). Leaders only.
 *
 * The command is hidden from developers in the Command Palette; this check
 * also covers keybindings and other ways of running it.
 * Resolves to the new board, or undefined if nothing was created.
 */
export async function createBoard(
  boards: BoardStore,
  askName: AskBoardName = askBoardName,
  onCreated?: (board: WorkBoard) => Thenable<unknown>,
): Promise<WorkBoard | undefined> {
  if (!isLeader()) {
    void vscode.window.showErrorMessage(LEADER_ONLY_MESSAGE);
    return undefined;
  }
  if (!vscode.workspace.workspaceFolders?.length) {
    void vscode.window.showErrorMessage(NO_FOLDER_MESSAGE);
    return undefined;
  }

  const name = await askName(boards.list());
  if (!name?.trim()) {
    return undefined;
  }

  let board: WorkBoard;
  try {
    board = await boards.create(name, currentUser());
    getLogger().info(`Created work board "${board.name}" (${board.id}).`);
    void vscode.window.showInformationMessage(`Work board "${board.name}" created.`);
  } catch (error) {
    const message = `Could not create the board: ${error instanceof Error ? error.message : String(error)}`;
    getLogger().error(message);
    void vscode.window.showErrorMessage(message);
    return undefined;
  }

  // Spec UC1: after naming the board, the leader picks the task file for it.
  await onCreated?.(board);
  return board;
}
