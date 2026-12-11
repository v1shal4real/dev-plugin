import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { SymbolExtractor } from './indexer';
import { createLogger, getLogger } from './logger';
import { getRole, onDidChangeRole } from './settings';
import { BoardStore, TaskStore } from './store';
import { registerViews } from './views';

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
  // Grammars are copied into dist/grammars by esbuild.js.
  const symbols = new SymbolExtractor(
    vscode.Uri.joinPath(context.extensionUri, 'dist', 'grammars'),
  );
  context.subscriptions.push(boards, tasks, symbols);

  registerViews(context, { boards, tasks });
  registerCommands(context, { boards, tasks, symbols });
  context.subscriptions.push(onDidChangeRole((role) => log.info(`Role changed to ${role}.`)));

  const version = context.extension.packageJSON.version as string;
  log.info(`Task Mapper v${version} activated (VS Code ${vscode.version}). Role: ${getRole()}.`);
}

export function deactivate(): void {
  try {
    getLogger().info('Task Mapper deactivated.');
  } catch {
    // Never activated; nothing to log.
  }
}
