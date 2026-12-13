/**
 * Commands
 *
 * Command palette handlers (import tasks, create board, map, re-index, open target, view suggestion). Registered from extension.ts.
 */
import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import type { CommandId } from '../constants';
import type { ApiKeyStore, LlmClient } from '../ai';
import type { IndexCache, SymbolExtractor } from '../indexer';
import type { BoardStore, TaskStore } from '../store';
import { checkAiConnection, chooseAiService, clearApiKey, setApiKey } from './apiKey';
import { createBoard } from './createBoard';
import { importTasks } from './importTasks';
import { mapTasks } from './mapTasks';
import { openTarget } from './openTarget';
import { reindex } from './reindex';
import { switchBoard } from './switchBoard';
import { viewSuggestion } from './viewSuggestion';

/** Shared state the command handlers work with. Created once in `activate`. */
export interface CommandServices {
  boards: BoardStore;
  tasks: TaskStore;
  /** Reads code symbols for Re-index Workspace. */
  symbols: SymbolExtractor;
  /** The CodeIndex saved on disk for this workspace. */
  indexCache: IndexCache;
  /** LLM API keys, kept in SecretStorage. */
  apiKeys: ApiKeyStore;
  /** Sends requests to the AI service and model the user chose. */
  llm: LlmClient;
}

/** Every command ID must have exactly one handler here. */
function handlersFor(services: CommandServices): Record<CommandId, (...args: never[]) => unknown> {
  return {
    [COMMAND_IDS.importTasks]: (file?: vscode.Uri) => importTasks(services, file),
    [COMMAND_IDS.createBoard]: () =>
      createBoard(services.boards, undefined, (board) =>
        importTasks(services, undefined, board.id),
      ),
    [COMMAND_IDS.switchBoard]: () => switchBoard(services),
    [COMMAND_IDS.mapTasks]: mapTasks,
    [COMMAND_IDS.reindex]: () => reindex(services.symbols, services.indexCache),
    [COMMAND_IDS.openTarget]: openTarget,
    [COMMAND_IDS.viewSuggestion]: viewSuggestion,
    [COMMAND_IDS.chooseAiService]: () => chooseAiService(services.apiKeys),
    [COMMAND_IDS.setApiKey]: () => setApiKey(services.apiKeys),
    [COMMAND_IDS.clearApiKey]: () => clearApiKey(services.apiKeys),
    [COMMAND_IDS.checkAiConnection]: () => checkAiConnection(services.llm),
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
