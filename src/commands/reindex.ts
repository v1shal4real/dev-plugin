import * as vscode from 'vscode';
import { describeWalk, walkWorkspace } from '../indexer';
import type { WalkResult } from '../indexer';
import { getLogger } from '../logger';
import { getIndexSettings } from '../settings';

export const NO_FOLDER_TO_INDEX = 'Open a folder first: Task Mapper indexes the open workspace.';

/**
 * Rebuilds the CodeIndex. For now it lists the files that would be indexed,
 * honouring .gitignore, the built-in excludes and the index settings; symbol
 * extraction and caching come in later stories.
 */
export async function reindex(): Promise<WalkResult | undefined> {
  const log = getLogger();
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    void vscode.window.showWarningMessage(NO_FOLDER_TO_INDEX);
    return undefined;
  }

  const settings = getIndexSettings();
  const started = Date.now();
  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Task Mapper: Finding files to index…',
      cancellable: true,
    },
    (_progress, token) => walkWorkspace(folders, settings, token),
  );

  const summary = describeWalk(result);
  log.info(`${summary} (${Date.now() - started} ms)`);
  if (result.truncated) {
    void vscode.window.showWarningMessage(
      `${summary} Raise taskMapper.index.maxFiles or add patterns to taskMapper.index.exclude.`,
    );
  } else {
    void vscode.window.showInformationMessage(summary);
  }
  return result;
}
