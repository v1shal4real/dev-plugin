import * as vscode from 'vscode';
import { registerViews } from './views';

let log: vscode.LogOutputChannel | undefined;

/**
 * Entry point. Runs once VS Code has finished starting up (see
 * `activationEvents` in package.json). Later milestones wire the
 * parser, indexer, mapper, store, commands and MCP server in here.
 */
export function activate(context: vscode.ExtensionContext): void {
  log = vscode.window.createOutputChannel('Task Mapper', { log: true });
  context.subscriptions.push(log);

  registerViews(context);

  const version = context.extension.packageJSON.version as string;
  log.info(`Task Mapper v${version} activated (VS Code ${vscode.version}).`);
}

export function deactivate(): void {
  log?.info('Task Mapper deactivated.');
}
