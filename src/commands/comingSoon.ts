import * as vscode from 'vscode';

/** Placeholder response for commands whose feature lands in a later milestone. */
export function showComingSoon(feature: string): void {
  void vscode.window.showInformationMessage(`Task Mapper: ${feature} is coming soon.`);
}
