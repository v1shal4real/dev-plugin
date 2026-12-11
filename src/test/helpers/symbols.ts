import * as assert from 'assert';
import * as vscode from 'vscode';
import type { CodeSymbol } from '../../models';

/** The grammars folder of the extension under test (built into dist/grammars). */
export function grammarsDir(): vscode.Uri {
  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'task-mapper');
  assert.ok(ext, 'extension should be installed in the test host');
  return vscode.Uri.joinPath(ext.extensionUri, 'dist', 'grammars');
}

/** Joins lines with \n, so a test can see which line each symbol is on. */
export const lines = (...text: string[]) => text.join('\n');

/** Name → [kind, exported, startLine, endLine]: the shape most tests check. */
export function outline(symbols: CodeSymbol[]): Record<string, [string, boolean, number, number]> {
  return Object.fromEntries(
    symbols.map((s) => [s.name, [s.kind, s.exported, s.startLine, s.endLine]]),
  );
}

/** Name → signature. */
export function signatures(symbols: CodeSymbol[]): Record<string, string | undefined> {
  return Object.fromEntries(symbols.map((s) => [s.name, s.signature]));
}
