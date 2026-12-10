import type * as vscode from 'vscode';
import { createLogger } from '../../logger';

/**
 * Tests load commands from source, not the running extension's bundle, so the
 * source copy of the logger needs creating. It is not disposed: VS Code shares
 * one "Task Mapper" channel by name, and closing it would close the running
 * extension's channel too.
 */
export function useTestLogger(): void {
  suiteSetup(() => {
    createLogger({ subscriptions: [] } as unknown as vscode.ExtensionContext);
  });
}
