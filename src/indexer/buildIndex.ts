import type * as vscode from 'vscode';
import type { CodeIndex, IndexedFile } from '../models';
import type { IndexSettings } from '../settings';
import { walkPaths, walkWorkspace } from './fileWalker';
import type { WalkResult } from './fileWalker';
import { attachGitContext, readGitContext } from './gitContext';
import type { GitContext } from './gitContext';
import type { IndexCache } from './indexCache';
import { extractSymbols } from './symbolExtractor';
import type { ExtractResult, SymbolExtractor } from './symbolExtractor';

export interface BuildIndexOptions {
  settings: IndexSettings;
  /** Add recent commit messages (`taskMapper.index.gitContext`). */
  gitContext: boolean;
  token?: vscode.CancellationToken;
  /** A short line on what is happening, plus how far along reading files is (0–100). */
  onProgress?: (message: string, percent?: number) => void;
  /** Passed on to `extractSymbols`. */
  providerTimeoutMs?: number;
}

export interface BuildIndexResult {
  index: CodeIndex;
  /** The cached index this run started from, if there was one. */
  previous?: CodeIndex;
  /** True if there was a usable cached index to start from. */
  fromCache: boolean;
  /** True if the files differ from the cached index (so `index.version` went up). */
  changed: boolean;
  /** Files in the cached index that are gone now (deleted, renamed or newly excluded). */
  removed: number;
  walk: WalkResult;
  symbols: ExtractResult;
  /** Recent commits, unless git context is off or indexing was cancelled. */
  git?: { context: GitContext; attached: number };
  /** Why the index could not be written to disk, if it couldn't. It is still returned. */
  saveError?: string;
}

/**
 * Builds the CodeIndex (spec: UC2): walks the workspace, reads symbols, adds git
 * context and saves the result to the cache. Files whose content hash matches the
 * cached index are not read again, so a re-index with no changes only pays for the
 * walk (and `git log`). A cancelled run is saved too, marked incomplete, keeping the
 * cached entries of files it had not reached so the next run can pick up from there.
 */
export async function buildIndex(
  folders: readonly vscode.WorkspaceFolder[],
  extractor: SymbolExtractor,
  cache: IndexCache,
  options: BuildIndexOptions,
): Promise<BuildIndexResult> {
  const { settings, token, onProgress } = options;
  const previous = await cache.load();
  const previousFiles = new Map(previous?.files.map((file) => [file.path, file]));

  onProgress?.('Finding files…');
  const walk = await walkWorkspace(folders, settings, token);
  const symbols = await extractSymbols(walk.files, extractor, {
    token,
    previous: previousFiles,
    providerTimeoutMs: options.providerTimeoutMs,
    onProgress: (done, total) =>
      onProgress?.(`Reading symbols (${done}/${total})…`, Math.floor((done / total) * 100)),
  });
  const cancelled = walk.cancelled || symbols.cancelled;

  let git: BuildIndexResult['git'];
  if (options.gitContext && !cancelled) {
    onProgress?.('Reading recent commits…');
    const context = await readGitContext(folders, { token });
    git = { context, attached: attachGitContext(symbols.files, context) };
  }

  const files = cancelled ? keepUnreached(symbols.files, previousFiles) : symbols.files;
  const complete = !cancelled;
  const skipped = { ...walk.skipped };
  const changed = !previous || previous.complete !== complete || !sameJson(previous.files, files);
  const index: CodeIndex = {
    version: previous ? previous.version + (changed ? 1 : 0) : 1,
    builtAt: changed || !previous ? new Date().toISOString() : previous.builtAt,
    complete,
    files,
    skipped,
  };

  const paths = new Set(files.map((file) => file.path));
  const result: BuildIndexResult = {
    index,
    previous,
    fromCache: previous !== undefined,
    changed,
    removed: [...previousFiles.keys()].filter((path) => !paths.has(path)).length,
    walk,
    symbols,
    git,
  };
  if (changed || !sameJson(previous?.skipped, skipped)) {
    try {
      await cache.save(index);
    } catch (error) {
      result.saveError = error instanceof Error ? error.message : String(error);
    }
  }
  return result;
}

export interface UpdateIndexResult {
  index: CodeIndex;
  previous: CodeIndex;
  /** True if the index changed (so `index.version` went up). */
  changed: boolean;
  /** Files that exist but couldn't be read or are left out now, so they don't look deleted. */
  unreadable: string[];
  /** Why the index could not be written to disk, if it couldn't. */
  saveError?: string;
}

/**
 * Re-reads only these files into the cached index (spec: UC5, incremental
 * re-index): changed files get new symbols, new ones are added, deleted files and
 * folders are dropped. Resolves undefined when there is no cached index yet, or
 * when only a full `buildIndex` can tell what to index (a folder or an ignore file
 * changed). Recent commits are kept from the last full index.
 */
export async function updateIndex(
  folders: readonly vscode.WorkspaceFolder[],
  extractor: SymbolExtractor,
  cache: IndexCache,
  uris: readonly vscode.Uri[],
  options: Pick<BuildIndexOptions, 'settings' | 'providerTimeoutMs'>,
): Promise<UpdateIndexResult | undefined> {
  const previous = await cache.load();
  if (!previous) {
    return undefined;
  }
  const walked = await walkPaths(folders, options.settings, uris);
  if (walked.needsFullWalk) {
    return undefined;
  }
  const previousFiles = new Map(previous.files.map((file) => [file.path, file]));
  const symbols = await extractSymbols(walked.files, extractor, {
    previous: previousFiles,
    providerTimeoutMs: options.providerTimeoutMs,
  });
  const unreadable = [...walked.skipped, ...symbols.failed.map((file) => file.path)];
  const dropped = [...walked.gone, ...unreadable];
  const isDropped = (path: string) => dropped.some((d) => path === d || path.startsWith(`${d}/`));

  const read = new Map(symbols.files.map((file) => [file.path, file]));
  const files = previous.files
    .filter((file) => !isDropped(file.path))
    .map((file) => {
      const now = read.get(file.path);
      if (!now) {
        return file;
      }
      read.delete(file.path);
      return file.recentCommits ? { ...now, recentCommits: file.recentCommits } : now;
    });
  // shortcut: new files past maxFiles are left out until the next full Re-index Workspace.
  files.push(...[...read.values()].slice(0, Math.max(0, options.settings.maxFiles - files.length)));

  const changed = !sameJson(previous.files, files);
  if (!changed) {
    return { index: previous, previous, changed, unreadable };
  }
  const index: CodeIndex = {
    ...previous,
    version: previous.version + 1,
    builtAt: new Date().toISOString(),
    files,
  };
  const result: UpdateIndexResult = { index, previous, changed, unreadable };
  try {
    await cache.save(index);
  } catch (error) {
    result.saveError = error instanceof Error ? error.message : String(error);
  }
  return result;
}

/** After a cancel: what was read, then the cached entries of files not reached yet. */
function keepUnreached(
  read: IndexedFile[],
  previous: ReadonlyMap<string, IndexedFile>,
): IndexedFile[] {
  const readPaths = new Set(read.map((file) => file.path));
  return [...read, ...[...previous.values()].filter((file) => !readPaths.has(file.path))];
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * One line on what the cache did, e.g. "Reused 40 unchanged files from the last
 * index; read 2 new or changed, dropped 1." Empty on a first run.
 */
export function describeCacheUse(result: BuildIndexResult): string {
  const parts: string[] = [];
  if (result.fromCache && !result.changed) {
    parts.push('Nothing changed since the last index.');
  } else if (result.fromCache) {
    const { reused, files } = result.symbols;
    let text = `Reused ${plural(reused, 'unchanged file', 'unchanged files')} from the last index`;
    const read = files.length - reused;
    if (read > 0) {
      text += `; read ${read} new or changed`;
    }
    if (result.removed > 0) {
      text += `${read > 0 ? ',' : ';'} dropped ${result.removed} that ${result.removed === 1 ? 'is' : 'are'} gone`;
    }
    parts.push(`${text}.`);
  }
  if (result.saveError) {
    parts.push(`Could not save the index for next time: ${result.saveError}`);
  }
  return parts.join(' ');
}
