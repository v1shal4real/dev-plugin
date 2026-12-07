/**
 * Commands
 *
 * Command palette handlers (import tasks, create board, map, re-index, open target, view suggestion). Registered from extension.ts.
 */
import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import type { CommandId } from '../constants';
import { createBoard } from './createBoard';
import { importTasks } from './importTasks';
import { mapTasks } from './mapTasks';
import { openTarget } from './openTarget';
import { reindex } from './reindex';
import { viewSuggestion } from './viewSuggestion';

/** Every command ID must have exactly one handler here. */
const handlers: Record<CommandId, (...args: unknown[]) => unknown> = {
  [COMMAND_IDS.importTasks]: importTasks,
  [COMMAND_IDS.createBoard]: createBoard,
  [COMMAND_IDS.mapTasks]: mapTasks,
  [COMMAND_IDS.reindex]: reindex,
  [COMMAND_IDS.openTarget]: openTarget,
  [COMMAND_IDS.viewSuggestion]: viewSuggestion,
};

export function registerCommands(context: vscode.ExtensionContext): void {
  for (const [id, handler] of Object.entries(handlers)) {
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));
  }
}
