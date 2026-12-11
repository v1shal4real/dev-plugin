import { execFile } from 'child_process';
import * as vscode from 'vscode';
import type { RecentCommit } from '../models';
import type { FileSymbols } from './symbolExtractor';

export interface GitContextOptions {
  /** Only commits from the last this many days. */
  days?: number;
  /** Keep at most this many commits per file, newest first. */
  perFile?: number;
  /** Read at most this many commits per folder, to bound the time on very busy repos. */
  maxCommits?: number;
  /** Give up on a folder after this long. */
  timeoutMs?: number;
  token?: vscode.CancellationToken;
}

export const DEFAULT_GIT_CONTEXT = {
  days: 30,
  perFile: 5,
  maxCommits: 2000,
  timeoutMs: 15_000,
} as const;

/** Commit subjects longer than this are cut and end with "…". */
export const MAX_COMMIT_MESSAGE_LENGTH = 200;

export interface GitContext {
  /** Path (as the walker writes it) → recent commits, newest first. */
  commits: Map<string, RecentCommit[]>;
  /** Folders whose history could not be read, and why, e.g. "not a git repository". */
  skipped: { folder: string; reason: string }[];
  cancelled: boolean;
}

/** Separates commits in our `git log` format; it can't appear in a commit subject. */
const RECORD = '\x1e';

/** Undoes git's C-style quoting of unusual paths, e.g. `"tab\there.ts"`. */
function unquote(path: string): string | undefined {
  if (!path.startsWith('"')) {
    return path;
  }
  try {
    return JSON.parse(path) as string;
  } catch {
    return undefined; // an octal escape JSON can't read; such a path won't match anyway
  }
}

function shorten(message: string): string {
  const line = message.replace(/\s+/g, ' ').trim();
  return line.length > MAX_COMMIT_MESSAGE_LENGTH
    ? `${line.slice(0, MAX_COMMIT_MESSAGE_LENGTH - 1).trimEnd()}…`
    : line;
}

/**
 * Reads the output of `git log --name-only --format=%x1e%cI%x09%s` (newest commit
 * first) into `commits`, keeping up to `perFile` commits per path. Each path is
 * written as `prefix` + the path git printed.
 */
export function parseGitLog(
  output: string,
  prefix: string,
  perFile: number,
  commits: Map<string, RecentCommit[]>,
): void {
  for (const record of output.split(RECORD)) {
    const [header, ...paths] = record.split('\n');
    const tab = header.indexOf('\t');
    if (tab === -1) {
      continue;
    }
    const commit: RecentCommit = {
      date: header.slice(0, tab),
      message: shorten(header.slice(tab + 1)),
    };
    for (const raw of paths) {
      const path = raw.trim() && unquote(raw.trim());
      if (!path) {
        continue;
      }
      const key = prefix + path;
      const list = commits.get(key) ?? [];
      if (list.length < perFile) {
        list.push(commit);
        commits.set(key, list);
      }
    }
  }
}

interface GitError extends Error {
  code?: string | number;
  killed?: boolean;
  stderr?: string;
}

/** A short reason for a failed `git log`, for the log and the summary. */
function reasonFor(error: GitError): string {
  if (error.code === 'ENOENT') {
    return 'git is not installed';
  }
  if (error.killed) {
    return 'git took too long';
  }
  const stderr = error.stderr ?? '';
  if (/not a git repository/i.test(stderr)) {
    return 'not a git repository';
  }
  if (/does not have any commits/i.test(stderr)) {
    return 'no commits yet';
  }
  const firstLine = stderr.split('\n').find((line) => line.trim() !== '');
  return firstLine ? `git failed: ${firstLine.trim()}` : `git failed: ${error.message}`;
}

function runGitLog(
  cwd: string,
  since: Date,
  maxCommits: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string> {
  const args = [
    '-c',
    'core.quotePath=false',
    'log',
    '--no-merges',
    '--no-color',
    `--since=${since.toISOString()}`,
    `--max-count=${maxCommits}`,
    '--name-only',
    '--relative', // paths relative to the workspace folder, even inside a bigger repo
    `--format=${RECORD}%cI%x09%s`,
  ];
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        signal,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stderr }));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

/**
 * Reads each workspace folder's recent commits (spec: UC2 step 4) with one
 * `git log` per folder, not one per file. Only the first line of each message is
 * kept. A folder whose history can't be read is skipped with a reason; nothing
 * here throws. Paths match the walker's, including the folder name prefix in a
 * multi-root workspace.
 */
export async function readGitContext(
  folders: readonly vscode.WorkspaceFolder[],
  options: GitContextOptions = {},
): Promise<GitContext> {
  const days = options.days ?? DEFAULT_GIT_CONTEXT.days;
  const perFile = options.perFile ?? DEFAULT_GIT_CONTEXT.perFile;
  const maxCommits = options.maxCommits ?? DEFAULT_GIT_CONTEXT.maxCommits;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_CONTEXT.timeoutMs;
  const result: GitContext = { commits: new Map(), skipped: [], cancelled: false };
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const prefixed = folders.length > 1;

  const abort = new AbortController();
  const listener = options.token?.onCancellationRequested(() => abort.abort());
  try {
    for (const folder of folders) {
      if (options.token?.isCancellationRequested) {
        result.cancelled = true;
        break;
      }
      if (!vscode.workspace.isTrusted) {
        result.skipped.push({ folder: folder.name, reason: 'the workspace is not trusted' });
        continue;
      }
      if (folder.uri.scheme !== 'file') {
        result.skipped.push({ folder: folder.name, reason: 'not a local folder' });
        continue;
      }
      try {
        const output = await runGitLog(
          folder.uri.fsPath,
          since,
          maxCommits,
          timeoutMs,
          abort.signal,
        );
        parseGitLog(output, prefixed ? `${folder.name}/` : '', perFile, result.commits);
      } catch (error) {
        if (abort.signal.aborted) {
          result.cancelled = true;
          break;
        }
        result.skipped.push({ folder: folder.name, reason: reasonFor(error as GitError) });
      }
    }
  } finally {
    listener?.dispose();
  }
  return result;
}

/** Adds each file's recent commits to it. Returns how many files got some. */
export function attachGitContext(files: FileSymbols[], context: GitContext): number {
  let count = 0;
  for (const file of files) {
    const commits = context.commits.get(file.path);
    if (commits) {
      file.recentCommits = commits;
      count++;
    }
  }
  return count;
}

/** One line for the summary, e.g. "Added recent commits to 120 files." */
export function describeGitContext(context: GitContext, attached: number): string {
  let text = `Added recent commits to ${attached} ${attached === 1 ? 'file' : 'files'}.`;
  for (const { folder, reason } of context.skipped) {
    text += ` No git history for ${folder}: ${reason}.`;
  }
  return text;
}
