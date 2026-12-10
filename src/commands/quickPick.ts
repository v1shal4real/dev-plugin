import * as vscode from 'vscode';

/** Shows a list and resolves to the chosen item. Tests pass their own to script the choices. */
export type PickOne = <T extends vscode.QuickPickItem>(
  items: readonly T[],
  options: vscode.QuickPickOptions,
) => Thenable<T | undefined>;

export const showQuickPick: PickOne = (items, options) =>
  vscode.window.showQuickPick(items, options);
