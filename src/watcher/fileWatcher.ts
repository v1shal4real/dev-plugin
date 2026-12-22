import * as vscode from 'vscode';
import { buildIndex, updateIndex } from '../indexer';
import type { IndexCache, SymbolExtractor } from '../indexer';
import { getLogger } from '../logger';
import { getIndexSettings, isGitContextEnabled } from '../settings';
import { followMappedPlaces } from './drift';
import type { DriftServices } from './drift';

/** How long to wait after the last file change before re-indexing (spec: UC5). */
export const WATCH_DELAY_MS = 2000;

export interface WatcherServices extends DriftServices {
  symbols: SymbolExtractor;
  indexCache: IndexCache;
}

/**
 * Watches the workspace for files being created, changed or deleted (saves,
 * renames, branch switches, edits made outside VS Code). Changes are gathered
 * until none came for `delayMs`, then only those files are re-read into the
 * index and mapped places are followed, as after Re-index Workspace. Does
 * nothing until the workspace has been indexed once. Works quietly: the log
 * says what happened.
 */
export class CodeWatcher implements vscode.Disposable {
  private readonly pending = new Map<string, vscode.Uri>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  /** Settles once the changes seen so far are in the index. */
  idle: Promise<void> = Promise.resolve();

  constructor(
    private readonly services: WatcherServices,
    private readonly delayMs = WATCH_DELAY_MS,
  ) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    const changed = (uri: vscode.Uri) => this.add(uri);
    this.disposables.push(
      watcher,
      watcher.onDidCreate(changed),
      watcher.onDidChange(changed),
      watcher.onDidDelete(changed),
    );
  }

  /** Queues a changed file and restarts the wait. */
  add(uri: vscode.Uri): void {
    this.pending.set(uri.toString(), uri);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delayMs);
  }

  private flush(): void {
    const uris = [...this.pending.values()];
    this.pending.clear();
    this.timer = undefined;
    this.idle = this.services.indexCache
      .exclusive(() => reindexChanged(this.services, uris))
      .catch((error: unknown) =>
        getLogger().warn(`Could not update the index after files changed: ${String(error)}`),
      );
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.pending.clear();
    vscode.Disposable.from(...this.disposables).dispose();
  }
}

/**
 * Re-reads these files into the index and follows mapped places. A changed
 * folder or ignore file needs a full (quiet) re-index instead.
 */
export async function reindexChanged(
  services: WatcherServices,
  uris: readonly vscode.Uri[],
): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0 || !(await services.indexCache.load())) {
    return;
  }
  const log = getLogger();
  const settings = getIndexSettings();
  const update = await updateIndex(folders, services.symbols, services.indexCache, uris, {
    settings,
  });
  if (update) {
    if (update.saveError) {
      log.warn(`Could not save the index cache: ${update.saveError}`);
    }
    if (update.changed) {
      log.info(`Re-indexed ${uris.length} changed ${uris.length === 1 ? 'file' : 'files'}.`);
      await followMappedPlaces(services, update.previous, update.index, {
        unreadable: new Set(update.unreadable),
        canTellGone: true,
      });
    }
    return;
  }

  log.info('A folder or ignore file changed: re-indexing the whole workspace.');
  const full = await buildIndex(folders, services.symbols, services.indexCache, {
    settings,
    gitContext: isGitContextEnabled(),
  });
  if (full.saveError) {
    log.warn(`Could not save the index cache: ${full.saveError}`);
  }
  if (full.changed) {
    await followMappedPlaces(services, full.previous, full.index, {
      unreadable: new Set(full.symbols.failed.map((file) => file.path)),
      canTellGone: full.index.complete && !full.walk.truncated,
    });
  }
}
