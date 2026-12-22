import * as vscode from 'vscode';
import { ApiKeyStore, CodeSharingConsent, LlmClient } from './ai';
import { registerCommands } from './commands';
import { IndexCache, SymbolExtractor } from './indexer';
import { createLogger, getLogger } from './logger';
import { getRole, onDidChangeRole } from './settings';
import { BoardStore, MappingStore, TaskStore } from './store';
import { registerViews } from './views';
import { CodeWatcher } from './watcher';

/**
 * Entry point. Runs once VS Code has finished starting up (see
 * `activationEvents` in package.json). Later milestones wire the
 * indexer, mapper, store and MCP server in here.
 */
export function activate(context: vscode.ExtensionContext): void {
  const log = createLogger(context);

  // Boards are kept per workspace, so each repo has its own boards.
  const boards = new BoardStore(context.workspaceState);
  const tasks = new TaskStore(context.workspaceState, boards);
  const mappings = new MappingStore(context.workspaceState);
  // Grammars are copied into dist/grammars by esbuild.js.
  const symbols = new SymbolExtractor(
    vscode.Uri.joinPath(context.extensionUri, 'dist', 'grammars'),
  );
  context.subscriptions.push(boards, tasks, mappings, symbols);
  const version = context.extension.packageJSON.version as string;
  // Kept in this workspace's own storage, so each repo has its own index.
  const indexCache = new IndexCache(context.storageUri, version);
  // API keys live in the OS keychain through SecretStorage, shared by all workspaces.
  const apiKeys = new ApiKeyStore(context.secrets);
  const llm = new LlmClient(apiKeys);
  context.subscriptions.push(llm);

  const { taskModal, chunkNavigator } = registerViews(context, { boards, tasks, mappings });
  // Which services may receive code, remembered per workspace.
  const codeSharing = new CodeSharingConsent(context.workspaceState);
  registerCommands(context, {
    boards,
    tasks,
    mappings,
    symbols,
    indexCache,
    apiKeys,
    llm,
    codeSharing,
    taskModal,
    chunkNavigator,
  });
  // Keeps the index and mapped lines up to date as files are saved, renamed or deleted.
  context.subscriptions.push(new CodeWatcher({ boards, tasks, mappings, symbols, indexCache }));
  context.subscriptions.push(onDidChangeRole((role) => log.info(`Role changed to ${role}.`)));

  log.info(`Task Mapper v${version} activated (VS Code ${vscode.version}). Role: ${getRole()}.`);
}

export function deactivate(): void {
  try {
    getLogger().info('Task Mapper deactivated.');
  } catch {
    // Never activated; nothing to log.
  }
}
