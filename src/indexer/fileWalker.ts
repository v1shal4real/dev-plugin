import { createHash } from 'crypto';
import ignore from 'ignore';
import type { Ignore } from 'ignore';
import * as vscode from 'vscode';
import type { IndexSettings } from '../settings';
import { fileExclusion, folderExclusion, looksBinary } from './excludes';
import type { SkipReason } from './excludes';

/** A file the indexer should look at. */
export interface WalkedFile {
  uri: vscode.Uri;
  /**
   * Path with forward slashes, relative to its workspace folder. In a
   * multi-root workspace it starts with the folder's name, e.g. `api/src/app.ts`.
   */
  path: string;
  /** Size in bytes. */
  size: number;
  /** SHA-256 of the file's bytes, hex. Lets the index cache tell which files changed. */
  contentHash: string;
  /** Number of lines; 0 for an empty file. Lets the mapper check line ranges. */
  lineCount?: number;
}

export interface WalkResult {
  /** Files to index, in path order. */
  files: WalkedFile[];
  /** How many files and folders were left out, by reason. A skipped folder counts once. */
  skipped: Record<SkipReason, number>;
  /** True if the walk stopped at `maxFiles` before seeing every file. */
  truncated: boolean;
  /** True if the walk was cancelled; `files` holds what was found until then. */
  cancelled: boolean;
}

/** `.gitignore` rules from one folder; their patterns are relative to `base`. */
interface IgnoreRules {
  base: string;
  rules: Ignore;
}

class StopWalk extends Error {}

/** SHA-256 of some bytes, hex: the `contentHash` of an indexed file. */
export function hashContent(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

/** Lines in a text file's bytes: line breaks, plus one if the last line has none. */
export function countLines(content: Uint8Array): number {
  let breaks = 0;
  for (const byte of content) {
    if (byte === 10) {
      breaks++;
    }
  }
  return content.length > 0 && content[content.length - 1] !== 10 ? breaks + 1 : breaks;
}

const posixJoin = (base: string, name: string) => (base ? `${base}/${name}` : name);

async function readText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}

/**
 * True if the `.gitignore` files in force ignore `path`. Later (deeper) files win,
 * so a `!pattern` in a subfolder can re-include what a parent ignored, as in git.
 */
function gitIgnored(stack: readonly IgnoreRules[], path: string, isFolder: boolean): boolean {
  let ignored = false;
  for (const { base, rules } of stack) {
    const relative = base ? path.slice(base.length + 1) : path;
    const result = rules.test(isFolder ? `${relative}/` : relative);
    if (result.ignored) {
      ignored = true;
    } else if (result.unignored) {
      ignored = false;
    }
  }
  return ignored;
}

/** Reads a file that passed the name and ignore checks; too large or binary files are skipped. */
async function readWalkedFile(
  uri: vscode.Uri,
  path: string,
  size: number,
  settings: IndexSettings,
): Promise<WalkedFile | SkipReason> {
  if (size > settings.maxFileSizeBytes) {
    return 'tooLarge';
  }
  const content = size > 0 ? await vscode.workspace.fs.readFile(uri) : new Uint8Array();
  if (looksBinary(content)) {
    return 'binary';
  }
  return { uri, path, size, contentHash: hashContent(content), lineCount: countLines(content) };
}

/**
 * Lists the files in the workspace worth indexing (spec: UC2 step 1). Honours every
 * `.gitignore` (and `.git/info/exclude`), the built-in excludes, the user's extra
 * excludes, the file size limit and `maxFiles`. Secret files are always left out.
 * Symlinks are not followed. Reads through `vscode.workspace.fs`, so remote
 * workspaces work too.
 */
export async function walkWorkspace(
  folders: readonly vscode.WorkspaceFolder[],
  settings: IndexSettings,
  token?: vscode.CancellationToken,
): Promise<WalkResult> {
  const result: WalkResult = {
    files: [],
    skipped: { gitignore: 0, excluded: 0, secret: 0, binary: 0, tooLarge: 0, symlink: 0 },
    truncated: false,
    cancelled: false,
  };
  const userExcludes = ignore().add(settings.exclude);
  const prefix = folders.length > 1;

  // Patterns in the exclude setting are relative to each workspace folder.
  let rootPrefixLength = 0;
  const userExcluded = (path: string, isFolder: boolean) => {
    const relative = path.slice(rootPrefixLength);
    return userExcludes.ignores(isFolder ? `${relative}/` : relative);
  };

  const skip = (reason: SkipReason) => {
    result.skipped[reason]++;
  };

  const checkCancelled = () => {
    if (token?.isCancellationRequested) {
      result.cancelled = true;
      throw new StopWalk();
    }
  };

  async function walkFolder(dir: vscode.Uri, path: string, stack: IgnoreRules[]): Promise<void> {
    checkCancelled();
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      return; // Unreadable folder: nothing to index there.
    }
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    if (entries.some(([name, type]) => name === '.gitignore' && type === vscode.FileType.File)) {
      const text = await readText(vscode.Uri.joinPath(dir, '.gitignore'));
      if (text) {
        stack = [...stack, { base: path, rules: ignore().add(text) }];
      }
    }

    for (const [name, type] of entries) {
      checkCancelled();
      const uri = vscode.Uri.joinPath(dir, name);
      const entryPath = posixJoin(path, name);

      if (type & vscode.FileType.SymbolicLink) {
        skip('symlink');
      } else if (type === vscode.FileType.Directory) {
        const reason =
          folderExclusion(name) ??
          (userExcluded(entryPath, true) ? 'excluded' : undefined) ??
          (gitIgnored(stack, entryPath, true) ? 'gitignore' : undefined);
        if (reason) {
          skip(reason);
        } else {
          await walkFolder(uri, entryPath, stack);
        }
      } else if (type === vscode.FileType.File) {
        await visitFile(uri, name, entryPath, stack);
      }
    }
  }

  async function visitFile(
    uri: vscode.Uri,
    name: string,
    path: string,
    stack: readonly IgnoreRules[],
  ): Promise<void> {
    const reason =
      fileExclusion(name) ??
      (userExcluded(path, false) ? 'excluded' : undefined) ??
      (gitIgnored(stack, path, false) ? 'gitignore' : undefined);
    if (reason) {
      skip(reason);
      return;
    }

    const { size } = await vscode.workspace.fs.stat(uri);
    const file = await readWalkedFile(uri, path, size, settings);
    if (typeof file === 'string') {
      skip(file);
      return;
    }
    if (result.files.length >= settings.maxFiles) {
      result.truncated = true;
      throw new StopWalk();
    }
    result.files.push(file);
  }

  try {
    for (const folder of folders) {
      const root = prefix ? folder.name : '';
      rootPrefixLength = root ? root.length + 1 : 0;
      const stack: IgnoreRules[] = [];
      const exclude = await readText(vscode.Uri.joinPath(folder.uri, '.git', 'info', 'exclude'));
      if (exclude) {
        stack.push({ base: root, rules: ignore().add(exclude) });
      }
      await walkFolder(folder.uri, root, stack);
    }
  } catch (error) {
    if (!(error instanceof StopWalk)) {
      throw error;
    }
  }
  return result;
}

export interface PathsResult {
  /** The files to read again. */
  files: WalkedFile[];
  /** Index paths that are gone: deleted files, or deleted folders (everything under them). */
  gone: string[];
  /** Index paths that exist but are left out now (secret, too large, binary, ignored, symlink). */
  skipped: string[];
  /** True if a folder or an ignore file changed, so only a full walk can tell what to index. */
  needsFullWalk: boolean;
}

/**
 * Checks just these files the way `walkWorkspace` would (spec: UC5, incremental
 * re-index): the same excludes, `.gitignore` rules along the path, size and binary
 * checks. Paths outside the workspace folders and in excluded folders are dropped
 * without a word. `maxFiles` is not checked here.
 */
export async function walkPaths(
  folders: readonly vscode.WorkspaceFolder[],
  settings: IndexSettings,
  uris: readonly vscode.Uri[],
): Promise<PathsResult> {
  const result: PathsResult = { files: [], gone: [], skipped: [], needsFullWalk: false };
  const userExcludes = ignore().add(settings.exclude);

  for (const uri of uris) {
    const folder = folders.find(
      (f) => f.uri.scheme === uri.scheme && uri.path.startsWith(`${f.uri.path}/`),
    );
    if (!folder) {
      continue;
    }
    const relative = uri.path.slice(folder.uri.path.length + 1);
    const root = folders.length > 1 ? folder.name : '';
    const path = posixJoin(root, relative);
    if (relative === '.git/info/exclude') {
      result.needsFullWalk = true;
      continue;
    }

    // Walk down to the file, collecting .gitignore rules and checking each folder as the walk would.
    const parts = relative.split('/');
    const name = parts.pop() ?? '';
    if (parts.some((part) => folderExclusion(part))) {
      continue; // .git, node_modules and the like: skip before reading any ignore files.
    }
    const stack: IgnoreRules[] = [];
    const exclude = await readText(vscode.Uri.joinPath(folder.uri, '.git', 'info', 'exclude'));
    if (exclude) {
      stack.push({ base: root, rules: ignore().add(exclude) });
    }
    let dir = folder.uri;
    let dirPath = root;
    let excluded = false;
    for (let i = 0; ; i++) {
      const text = await readText(vscode.Uri.joinPath(dir, '.gitignore'));
      if (text) {
        stack.push({ base: dirPath, rules: ignore().add(text) });
      }
      if (i === parts.length) {
        break;
      }
      dir = vscode.Uri.joinPath(dir, parts[i]);
      dirPath = posixJoin(dirPath, parts[i]);
      if (
        userExcludes.ignores(`${parts.slice(0, i + 1).join('/')}/`) ||
        gitIgnored(stack, dirPath, true)
      ) {
        excluded = true;
        break;
      }
    }
    if (excluded) {
      continue;
    }
    if (name === '.gitignore') {
      result.needsFullWalk = true;
      continue;
    }
    if (fileExclusion(name) || userExcludes.ignores(relative) || gitIgnored(stack, path, false)) {
      result.skipped.push(path);
      continue;
    }

    let stat: vscode.FileStat;
    try {
      stat = await vscode.workspace.fs.stat(uri);
    } catch {
      result.gone.push(path);
      continue;
    }
    if (stat.type & vscode.FileType.SymbolicLink) {
      result.skipped.push(path);
    } else if (stat.type === vscode.FileType.Directory) {
      result.needsFullWalk = true;
    } else if (stat.type === vscode.FileType.File) {
      const file = await readWalkedFile(uri, path, stat.size, settings);
      if (typeof file === 'string') {
        result.skipped.push(path);
      } else {
        result.files.push(file);
      }
    }
  }
  return result;
}

const REASON_LABELS: Record<SkipReason, [one: string, many: string]> = {
  gitignore: ['in .gitignore', 'in .gitignore'],
  excluded: ['excluded', 'excluded'],
  secret: ['secret file', 'secret files'],
  binary: ['binary', 'binary'],
  tooLarge: ['too large', 'too large'],
  symlink: ['symlink', 'symlinks'],
};

/** One line for a walk, e.g. "Found 42 files to index. Skipped 9: 6 in .gitignore, 2 excluded, 1 secret file." */
export function describeWalk(result: WalkResult): string {
  const found = result.files.length;
  let text = `Found ${found} ${found === 1 ? 'file' : 'files'} to index`;
  if (result.cancelled) {
    text += ' before the walk was cancelled';
  } else if (result.truncated) {
    text += ` (stopped at the limit of ${found}; add excludes to cover the rest)`;
  }
  text += '.';

  const parts = (Object.keys(REASON_LABELS) as SkipReason[])
    .filter((reason) => result.skipped[reason] > 0)
    .map((reason) => {
      const count = result.skipped[reason];
      return `${count} ${REASON_LABELS[reason][count === 1 ? 0 : 1]}`;
    });
  if (parts.length > 0) {
    const total = Object.values(result.skipped).reduce((sum, n) => sum + n, 0);
    text += ` Skipped ${total}: ${parts.join(', ')}.`;
  }
  return text;
}
