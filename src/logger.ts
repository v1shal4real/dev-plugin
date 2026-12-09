import * as vscode from 'vscode';

let channel: vscode.LogOutputChannel | undefined;

/** Creates the "Task Mapper" Output channel. Called once from `activate`. */
export function createLogger(context: vscode.ExtensionContext): vscode.LogOutputChannel {
  channel = vscode.window.createOutputChannel('Task Mapper', { log: true });
  context.subscriptions.push(channel);
  return channel;
}

/** The "Task Mapper" Output channel. Only valid after the extension has activated. */
export function getLogger(): vscode.LogOutputChannel {
  if (!channel) {
    throw new Error('Task Mapper logger used before the extension activated.');
  }
  return channel;
}
