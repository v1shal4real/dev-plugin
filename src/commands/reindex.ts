import * as vscode from 'vscode';
import {
  attachGitContext,
  describeGitContext,
  describeSymbols,
  describeWalk,
  extractSymbols,
  readGitContext,
  walkWorkspace,
} from '../indexer';
import type { ExtractResult, GitContext, SymbolExtractor, WalkResult } from '../indexer';
import { getLogger } from '../logger';
import { getIndexSettings, isGitContextEnabled } from '../settings';

export const NO_FOLDER_TO_INDEX = 'Open a folder first: Task Mapper indexes the open workspace.';

export interface ReindexResult {
  walk: WalkResult;
  symbols: ExtractResult;
  /** Recent commits, unless `taskMapper.index.gitContext` is off or indexing was cancelled. */
  git?: { context: GitContext; attached: number };
}

/**
 * Rebuilds the CodeIndex. For now it lists the files worth indexing (honouring
 * .gitignore, the built-in excludes and the index settings) and reads their symbols:
 * with tree-sitter, else VS Code's symbol providers, else path only. Then, if git
 * context is on, adds each file's recent commit messages. Caching comes in a later
 * story.
 */
export async function reindex(extractor: SymbolExtractor): Promise<ReindexResult | undefined> {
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
      title: 'Task Mapper: Indexing workspace',
      cancellable: true,
    },
    async (progress, token): Promise<ReindexResult> => {
      progress.report({ message: 'Finding files…' });
      const walk = await walkWorkspace(folders, settings, token);
      let reported = 0;
      const symbols = await extractSymbols(walk.files, extractor, {
        token,
        onProgress: (done, total) => {
          const percent = Math.floor((done / total) * 100);
          progress.report({
            message: `Reading symbols (${done}/${total})…`,
            increment: percent - reported,
          });
          reported = percent;
        },
      });
      if (!isGitContextEnabled() || walk.cancelled || symbols.cancelled) {
        return { walk, symbols };
      }
      progress.report({ message: 'Reading recent commits…' });
      const context = await readGitContext(folders, { token });
      const attached = attachGitContext(symbols.files, context);
      return { walk, symbols, git: { context, attached } };
    },
  );

  const parts = [describeWalk(result.walk), describeSymbols(result.symbols)];
  if (result.git) {
    parts.push(describeGitContext(result.git.context, result.git.attached));
  }
  const summary = parts.join(' ');
  log.info(`${summary} (${Date.now() - started} ms)`);
  for (const { path, error } of result.symbols.failed) {
    log.warn(`Could not read ${path}: ${error}`);
  }
  for (const { path, error } of result.symbols.warnings) {
    log.warn(`Fell back to a simpler way of reading ${path}: ${error}`);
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
