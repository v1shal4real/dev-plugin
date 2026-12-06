import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { getRole, onDidChangeRole } from './settings';
import { registerViews } from './views';

let log: vscode.LogOutputChannel | undefined;

/**
 * Entry point. Runs once VS Code has finished starting up (see
 * `activationEvents` in package.json). Later milestones wire the
 * parser, indexer, mapper, store and MCP server in here.
 */
export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Task Mapper', { log: true });
  log = output;
  context.subscriptions.push(output);

  registerViews(context);
  registerCommands(context);
  context.subscriptions.push(onDidChangeRole((role) => output.info(`Role changed to ${role}.`)));

  const version = context.extension.packageJSON.version as string;
  output.info(`Task Mapper v${version} activated (VS Code ${vscode.version}). Role: ${getRole()}.`);
}

export function deactivate(): void {
  log?.info('Task Mapper deactivated.');
}
