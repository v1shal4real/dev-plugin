/**
 * The code that may go into a mapping request when code sharing allows it
 * (`taskMapper.llm.codeSharing`). `readSources` reads the shortlisted files;
 * `codeExcerpt` picks the lines worth sending from one of them: the whole file
 * if it is short, otherwise the symbols the tasks matched. Secret files are
 * never read, whatever the setting.
 */
import * as vscode from 'vscode';
import { isSecretFile } from '../indexer/excludes';
import type { IndexedFile } from '../models';

/** Lines of code from one file, numbered from `startLine`. */
export interface CodeExcerpt {
  startLine: number;
  lines: string[];
  /** Lines left out after this excerpt, because a symbol was longer than allowed. */
  omittedAfter: number;
}

export interface ExcerptLimits {
  /** A file with at most this many lines is sent whole. */
  wholeFileLines: number;
  /** A matched symbol longer than this is cut after this many lines. */
  linesPerSymbol: number;
  /** Most lines sent from one file. 0 sends none. */
  linesPerFile: number;
}

/** Lines shown before and after a matched symbol, so a new function can be placed exactly. */
const CONTEXT_LINES = 2;

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** True if a file may never be sent, by its name. */
export function isPrivateFile(path: string): boolean {
  return isSecretFile(fileName(path));
}

/**
 * The lines of `text` worth sending for `file`: all of it if short enough
 * (cut to `limits.linesPerFile`), otherwise the symbols named in `matched` (with a little context), in file
 * order, up to `limits.linesPerFile`. With nothing matched in a long file,
 * nothing is sent and the outline has to do.
 */
export function codeExcerpt(
  file: IndexedFile,
  text: string,
  matched: ReadonlySet<string>,
  limits: ExcerptLimits,
): CodeExcerpt[] {
  if (limits.linesPerFile <= 0 || isPrivateFile(file.path)) {
    return [];
  }
  const all = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  if (all.length <= limits.wholeFileLines) {
    const lines = all.slice(0, limits.linesPerFile);
    return [{ startLine: 1, lines, omittedAfter: all.length - lines.length }];
  }

  // Line ranges of the matched symbols, merged where they overlap or touch.
  const ranges = file.symbols
    .filter((symbol) => matched.has(symbol.name))
    .map((symbol) => {
      const start = Math.max(1, symbol.startLine - CONTEXT_LINES);
      const end = Math.min(all.length, symbol.endLine + CONTEXT_LINES);
      const cutEnd = Math.min(end, start + CONTEXT_LINES + limits.linesPerSymbol - 1);
      return { start, end: cutEnd, omitted: end - cutEnd };
    })
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number; omitted: number }[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + 1) {
      if (range.end > last.end) {
        last.end = range.end;
        last.omitted = range.omitted;
      }
    } else {
      merged.push({ ...range });
    }
  }

  const excerpts: CodeExcerpt[] = [];
  let budget = limits.linesPerFile;
  for (const range of merged) {
    if (budget <= 0) {
      break;
    }
    const end = Math.min(range.end, range.start + budget - 1);
    excerpts.push({
      startLine: range.start,
      lines: all.slice(range.start - 1, end),
      omittedAfter: range.omitted + (range.end - end),
    });
    budget -= end - range.start + 1;
  }
  return excerpts;
}

/** Where an indexed path lives: in a multi-root workspace it starts with the folder's name. */
export function uriForIndexedPath(
  path: string,
  folders: readonly vscode.WorkspaceFolder[],
): vscode.Uri | undefined {
  if (folders.length === 1) {
    return vscode.Uri.joinPath(folders[0].uri, ...path.split('/'));
  }
  const slash = path.indexOf('/');
  const folder = folders.find((f) => f.name === path.slice(0, slash));
  return folder && slash > 0
    ? vscode.Uri.joinPath(folder.uri, ...path.slice(slash + 1).split('/'))
    : undefined;
}

/** Files larger than this are not read for sending. The index skips them anyway. */
const MAX_SOURCE_BYTES = 1024 * 1024;

/**
 * Reads the text of `paths` for a mapping request. Secret files, files that
 * are missing, too large or binary are left out. Call it only after code
 * sharing was allowed (see `decideCodeSharing`).
 */
export async function readSources(
  paths: readonly string[],
  folders: readonly vscode.WorkspaceFolder[] = vscode.workspace.workspaceFolders ?? [],
): Promise<Map<string, string>> {
  const sources = new Map<string, string>();
  for (const path of paths) {
    const uri = isPrivateFile(path) ? undefined : uriForIndexedPath(path, folders);
    if (!uri) {
      continue;
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.byteLength <= MAX_SOURCE_BYTES && !bytes.subarray(0, 8192).includes(0)) {
        sources.set(path, new TextDecoder().decode(bytes));
      }
    } catch {
      // Deleted or unreadable since indexing: the outline will do.
    }
  }
  return sources;
}
