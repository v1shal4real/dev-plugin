/**
 * Commands
 *
 * Command palette handlers (import tasks, create board, map, re-index, open target, view suggestion). Registered from extension.ts.
 */
import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import type { CommandId } from '../constants';
import type { ApiKeyStore, CodeSharingConsent, LlmClient } from '../ai';
import type { IndexCache, SymbolExtractor } from '../indexer';
import type { BoardStore, MappingStore, TaskStore } from '../store';
import type { ChunkNavigator, TaskModal } from '../views';
import { checkAiConnection, chooseAiService, clearApiKey, setApiKey } from './apiKey';
import { changeStatus } from './changeStatus';
import type { ChangeStatusTarget } from './changeStatus';
import { createBoard } from './createBoard';
import { importTasks } from './importTasks';
import { mapTasks } from './mapTasks';
import { openTarget } from './openTarget';
import { openTask } from './openTask';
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
  /** What mapping found for each task. */
  mappings: MappingStore;
  /** Services the user let receive code in this workspace. */
  codeSharing: CodeSharingConsent;
  /** Jira-style task modals. */
  taskModal: TaskModal;
  /** "1 of N" chunk navigation in the editor. */
  chunkNavigator: ChunkNavigator;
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
    [COMMAND_IDS.openTask]: (target?: Parameters<typeof openTask>[1]) => openTask(services, target),
    [COMMAND_IDS.startWork]: (target?: ChangeStatusTarget) =>
      changeStatus(services, 'startWork', target),
    [COMMAND_IDS.submitForReview]: (target?: ChangeStatusTarget) =>
      changeStatus(services, 'submitForReview', target),
    [COMMAND_IDS.approve]: (target?: ChangeStatusTarget) =>
      changeStatus(services, 'approve', target),
    [COMMAND_IDS.requestChanges]: (target?: ChangeStatusTarget) =>
      changeStatus(services, 'requestChanges', target),
    [COMMAND_IDS.mapTasks]: (target?: Parameters<typeof mapTasks>[1]) => mapTasks(services, target),
    [COMMAND_IDS.reindex]: () => reindex(services.symbols, services.indexCache),
    [COMMAND_IDS.openTarget]: (args?: Parameters<typeof openTarget>[1]) =>
      openTarget(services, args),
    [COMMAND_IDS.nextChunk]: () => services.chunkNavigator.next(),
    [COMMAND_IDS.previousChunk]: () => services.chunkNavigator.previous(),
    [COMMAND_IDS.stopChunkNavigation]: () => services.chunkNavigator.stop(),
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
