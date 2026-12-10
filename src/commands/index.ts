/**
 * Commands
 *
 * Command palette handlers (import tasks, create board, map, re-index, open target, view suggestion). Registered from extension.ts.
 */
import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import type { CommandId } from '../constants';
import type { BoardStore } from '../store';
import { createBoard } from './createBoard';
import { importTasks } from './importTasks';
import { mapTasks } from './mapTasks';
import { openTarget } from './openTarget';
import { reindex } from './reindex';
import { viewSuggestion } from './viewSuggestion';

/** Shared state the command handlers work with. Created once in `activate`. */
export interface CommandServices {
  boards: BoardStore;
}

/** Every command ID must have exactly one handler here. */
function handlersFor({
  boards,
}: CommandServices): Record<CommandId, (...args: never[]) => unknown> {
  return {
    [COMMAND_IDS.importTasks]: importTasks,
    [COMMAND_IDS.createBoard]: () => createBoard(boards),
    [COMMAND_IDS.mapTasks]: mapTasks,
    [COMMAND_IDS.reindex]: reindex,
    [COMMAND_IDS.openTarget]: openTarget,
    [COMMAND_IDS.viewSuggestion]: viewSuggestion,
  };
}

export function registerCommands(
  context: vscode.ExtensionContext,
  services: CommandServices,
): void {
  for (const [id, handler] of Object.entries(handlersFor(services))) {
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));
  }
}
