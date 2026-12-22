import * as vscode from 'vscode';
import type { CodeIndex } from '../models';

/**
 * Bump this when what the indexer writes changes shape or meaning (for example a
 * collector starts finding new symbols), so caches written before are rebuilt.
 */
export const INDEX_FORMAT = 2;

export const INDEX_FILE_NAME = 'code-index.json';

/** What is written to disk: the index plus what decides whether it can be trusted. */
interface StoredIndex {
  format: number;
  /** A new extension version may read symbols differently, so its cache starts fresh. */
  extensionVersion: string;
  index: CodeIndex;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** A light check that a parsed cache file holds an index we can use. */
function isCodeIndex(value: unknown): value is CodeIndex {
  return (
    isObject(value) &&
    typeof value.version === 'number' &&
    typeof value.builtAt === 'string' &&
    typeof value.complete === 'boolean' &&
    isObject(value.skipped) &&
    Array.isArray(value.files) &&
    value.files.every(
      (file) =>
        isObject(file) &&
        typeof file.path === 'string' &&
        typeof file.language === 'string' &&
        typeof file.sizeBytes === 'number' &&
        typeof file.contentHash === 'string' &&
        typeof file.source === 'string' &&
        Array.isArray(file.symbols),
    )
  );
}

/**
 * Keeps the CodeIndex on disk, in the extension's storage for this workspace
 * (`context.storageUri`), so it survives reloads and the next re-index only reads
 * changed files. Never throws on load: a missing, unreadable, corrupt or outdated
 * cache just means a full re-index.
 */
export class IndexCache {
  private loaded: Promise<CodeIndex | undefined> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * @param dir the folder to keep the cache in; undefined (no workspace storage,
   *   e.g. an untitled multi-root workspace) turns caching off.
   */
  constructor(
    private readonly dir: vscode.Uri | undefined,
    private readonly extensionVersion: string,
  ) {}

  /** False when there is nowhere to keep the cache. */
  get enabled(): boolean {
    return this.dir !== undefined;
  }

  private get file(): vscode.Uri | undefined {
    return this.dir && vscode.Uri.joinPath(this.dir, INDEX_FILE_NAME);
  }

  /** The cached index, read from disk once and then kept in memory. */
  load(): Promise<CodeIndex | undefined> {
    this.loaded ??= this.read();
    return this.loaded;
  }

  /** Writes the index to disk and keeps it as the current one. */
  async save(index: CodeIndex): Promise<void> {
    this.loaded = Promise.resolve(index);
    const file = this.file;
    if (!this.dir || !file) {
      return;
    }
    const stored: StoredIndex = {
      format: INDEX_FORMAT,
      extensionVersion: this.extensionVersion,
      index,
    };
    await vscode.workspace.fs.createDirectory(this.dir);
    // Write beside it, then swap, so a crash mid-write never leaves half a file.
    const temp = vscode.Uri.joinPath(this.dir, `${INDEX_FILE_NAME}.tmp`);
    await vscode.workspace.fs.writeFile(temp, new TextEncoder().encode(JSON.stringify(stored)));
    await vscode.workspace.fs.rename(temp, file, { overwrite: true });
  }

  /**
   * Runs `work` after any work queued before it has finished, so a re-index and
   * the file watcher never build on the same old index at once.
   */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Forgets the cached index, on disk too. */
  async clear(): Promise<void> {
    this.loaded = Promise.resolve(undefined);
    const file = this.file;
    if (file) {
      await vscode.workspace.fs.delete(file).then(undefined, () => undefined);
    }
  }

  private async read(): Promise<CodeIndex | undefined> {
    const file = this.file;
    if (!file) {
      return undefined;
    }
    try {
      const stored = JSON.parse(
        new TextDecoder().decode(await vscode.workspace.fs.readFile(file)),
      ) as unknown;
      if (
        isObject(stored) &&
        stored.format === INDEX_FORMAT &&
        stored.extensionVersion === this.extensionVersion &&
        isCodeIndex(stored.index)
      ) {
        return stored.index;
      }
    } catch {
      // No cache yet, or not readable: index from scratch.
    }
    return undefined;
  }
}
