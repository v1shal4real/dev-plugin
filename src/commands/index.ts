/**
 * Commands
 *
 * Command palette handlers (import tasks, create board, map, re-index, open target, view suggestion). Registered from extension.ts.
 */
import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import type { CommandId } from '../constants';
import { createBoard } from './createBoard';

/** Every command ID must have exactly one handler here. */
const handlers: Record<CommandId, (...args: unknown[]) => unknown> = {
  [COMMAND_IDS.createBoard]: createBoard,
};

export function registerCommands(context: vscode.ExtensionContext): void {
  for (const [id, handler] of Object.entries(handlers)) {
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));
  }
}
