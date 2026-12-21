import * as vscode from 'vscode';
import {
  buildIndex,
  describeCacheUse,
  describeGitContext,
  describeSymbols,
  describeWalk,
} from '../indexer';
import type { BuildIndexResult, IndexCache, SymbolExtractor } from '../indexer';
import { getLogger } from '../logger';
import { getIndexSettings, isGitContextEnabled } from '../settings';
import { checkDrift, describeDrift } from '../watcher';
import type { DriftServices } from '../watcher';

export const NO_FOLDER_TO_INDEX = 'Open a folder first: Task Mapper indexes the open workspace.';

export type ReindexResult = BuildIndexResult;

export interface ReindexServices extends DriftServices {
  symbols: SymbolExtractor;
  indexCache: IndexCache;
}

/**
 * Re-index Workspace: rebuilds the index, then follows mapped places whose
 * files changed (spec: UC5). Moved functions get their new lines; a task whose
 * function or file is gone is noted and, if Mapped or Needs Review, becomes Stale.
 */
export async function reindexWorkspace(
  services: ReindexServices,
): Promise<ReindexResult | undefined> {
  const result = await reindex(services.symbols, services.indexCache);
  if (!result?.changed) {
    return result;
  }
  const drift = await checkDrift(services, result.previous, result.index, {
    unreadable: new Set(result.symbols.failed.map((file) => file.path)),
    canTellGone: result.index.complete && !result.walk.truncated,
  });
  const summary = describeDrift(drift);
  if (summary) {
    getLogger().info(`Mapped places: ${summary}`);
  }
  for (const { taskId, why, becameStale } of drift.lost) {
    getLogger().warn(`Task ${taskId}: ${why}${becameStale ? ' Now Stale.' : ''}`);
  }
  return result;
}

/**
 * Rebuilds the CodeIndex and saves it for next time: lists the files worth indexing
 * (honouring .gitignore, the built-in excludes and the index settings), reads their
 * symbols (tree-sitter, else VS Code's symbol providers, else path only) and, if git
 * context is on, their recent commit messages. Files unchanged since the cached
 * index are not read again.
 */
export async function reindex(
  extractor: SymbolExtractor,
  cache: IndexCache,
): Promise<ReindexResult | undefined> {
  const log = getLogger();
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    void vscode.window.showWarningMessage(NO_FOLDER_TO_INDEX);
    return undefined;
  }

  const started = Date.now();
  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Task Mapper: Indexing workspace',
      cancellable: true,
    },
    (progress, token) => {
      let reported = 0;
      return buildIndex(folders, extractor, cache, {
        settings: getIndexSettings(),
        gitContext: isGitContextEnabled(),
        token,
        onProgress: (message, percent) => {
          if (percent === undefined) {
            progress.report({ message });
          } else {
            progress.report({ message, increment: percent - reported });
            reported = percent;
          }
        },
      });
    },
  );

  const parts = [describeWalk(result.walk), describeSymbols(result.symbols)];
  if (result.git) {
    parts.push(describeGitContext(result.git.context, result.git.attached));
  }
  parts.push(describeCacheUse(result));
  const summary = parts.filter((part) => part !== '').join(' ');
  log.info(`${summary} (${Date.now() - started} ms)`);
  for (const { path, error } of result.symbols.failed) {
    log.warn(`Could not read ${path}: ${error}`);
  }
  for (const { path, error } of result.symbols.warnings) {
    log.warn(`Fell back to a simpler way of reading ${path}: ${error}`);
  }
  if (result.saveError) {
    log.warn(`Could not save the index cache: ${result.saveError}`);
  }
  if (result.walk.truncated) {
    void vscode.window.showWarningMessage(
      `${summary} Raise taskMapper.index.maxFiles or add patterns to taskMapper.index.exclude.`,
    );
  } else {
    void vscode.window.showInformationMessage(summary);
  }
  return result;
}
