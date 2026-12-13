/**
 * Reads the AI's reply to a mapping request and checks it against the index
 * (spec: UC3 step 4 and Appendix B). Every path must be a file in the index,
 * every symbol one of that file's symbols and every line range inside the
 * file. Targets that fail are dropped, never repaired by guessing; line ranges
 * of named symbols come from the index, not from the AI. New functions must go
 * in an existing file, new files in an existing folder, and the places that
 * will use them must exist too.
 */
import { stripCodeFence } from '../ai/openAiCompatibleProvider';
import type {
  Chunk,
  CodeIndex,
  CodeSymbol,
  IndexedFile,
  NewCode,
  Target,
  TaskMapping,
  UsePlace,
} from '../models';
import { isPrivateFile } from './codeSources';

export interface ValidateOptions {
  /** The task ids sent in the request (`MappingPrompt.taskIds`), in order. */
  taskIds: readonly string[];
  /** The index the request was built from. */
  index: CodeIndex;
  /** Most targets kept per task (spec: up to five). */
  maxTargets?: number;
  /** For `mappedAt`; the current time by default. */
  now?: () => Date;
}

/** What part of a reply was dropped. */
export type DroppedPart = 'task' | 'target' | 'newCode' | 'usedIn';

/** Something in the reply that was left out, and why, for the log. */
export interface Dropped {
  part: DroppedPart;
  reason: string;
  taskId?: string;
  path?: string;
  /** The symbol or new code name, if any. */
  name?: string;
  /** The item as the AI wrote it, so it can be sent back for a re-check. */
  raw?: unknown;
  /** For a use place: the new code it belongs to. */
  parent?: NewCodeRef;
  /** What happened when the AI was asked about it again, if it was. */
  recheck?: string;
}

/** Which piece of new code something belongs to. */
export interface NewCodeRef {
  kind: NewCode['kind'];
  path: string;
  name: string;
}

export interface ValidationResult {
  /** One per task that was answered, in request order. */
  mappings: TaskMapping[];
  /** Tasks in the request the reply said nothing about. The caller can retry or mark them failed. */
  missingTaskIds: string[];
  dropped: Dropped[];
}

/** The reply could not be read at all. */
export class MappingResponseError extends Error {
  constructor(
    readonly reason: 'not_json' | 'wrong_shape',
    message: string,
  ) {
    super(message);
    this.name = 'MappingResponseError';
  }
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function confidence(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : undefined;
}

/** Forward slashes, no leading `./` or `/`; undefined if it climbs out with `..`. */
export function normalizePath(path: string): string | undefined {
  const parts = path
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part !== '' && part !== '.');
  return parts.length === 0 || parts.includes('..') ? undefined : parts.join('/');
}

/** Finds files and symbols in the index, forgiving small slips in how the AI wrote them. */
export class IndexLookup {
  private readonly files = new Map<string, IndexedFile>();
  private readonly byLowerCase = new Map<string, IndexedFile | null>();
  private readonly folders = new Set<string>();

  constructor(index: CodeIndex) {
    for (const file of index.files) {
      this.files.set(file.path, file);
      const lower = file.path.toLowerCase();
      // Two files differing only in case: neither can be matched by case alone.
      this.byLowerCase.set(lower, this.byLowerCase.has(lower) ? null : file);
      const parts = file.path.split('/');
      for (let i = 0; i < parts.length; i++) {
        this.folders.add(parts.slice(0, i).join('/'));
      }
    }
  }

  /** The file at `path`: exact, or the only file whose path matches ignoring case. */
  file(path: string): IndexedFile | undefined {
    const normal = normalizePath(path);
    if (!normal) {
      return undefined;
    }
    return this.files.get(normal) ?? this.byLowerCase.get(normal.toLowerCase()) ?? undefined;
  }

  /** Every indexed file. */
  allFiles(): IndexedFile[] {
    return [...this.files.values()];
  }

  /** Every folder holding indexed files, sorted (`''` is the top). */
  allFolders(): string[] {
    return [...this.folders].sort();
  }

  /** True if some indexed file sits in `folder` or below it (`''` is the top). */
  hasFolder(folder: string): boolean {
    return this.folders.has(folder);
  }

  /**
   * The symbol `name` in `file`: exact; else the only one matching ignoring
   * case; else the only member called that (`login` for `AuthService.login`).
   */
  symbol(file: IndexedFile, name: string): CodeSymbol | undefined {
    const unique = (found: CodeSymbol[]) => (found.length === 1 ? found[0] : undefined);
    const lower = name.trim().toLowerCase();
    return (
      file.symbols.find((s) => s.name === name.trim()) ??
      unique(file.symbols.filter((s) => s.name.toLowerCase() === lower)) ??
      unique(file.symbols.filter((s) => s.name.toLowerCase().endsWith(`.${lower}`)))
    );
  }
}

/** True if `line` is a line of `file` (any positive line if its length is unknown). */
function inFile(file: IndexedFile, line: number): boolean {
  return line >= 1 && (file.lineCount === undefined || line <= file.lineCount);
}

const DEFAULT_MAX_TARGETS = 5;

/**
 * Parses and checks a mapping reply. Throws `MappingResponseError` only when
 * the reply is not JSON in the expected shape; anything wrong inside it is
 * dropped and listed in `dropped`.
 */
export function parseMappingResponse(reply: string, options: ValidateOptions): ValidationResult {
  let data: unknown;
  try {
    data = JSON.parse(stripCodeFence(reply.trim()));
  } catch {
    throw new MappingResponseError('not_json', 'The AI reply was not valid JSON.');
  }
  if (!isObject(data) || !Array.isArray(data.results)) {
    throw new MappingResponseError(
      'wrong_shape',
      'The AI reply had no "results" list, so it could not be read.',
    );
  }

  const lookup = new IndexLookup(options.index);
  const maxTargets = options.maxTargets ?? DEFAULT_MAX_TARGETS;
  const mappedAt = (options.now?.() ?? new Date()).toISOString();
  const wanted = new Set(options.taskIds);
  const byTask = new Map<string, TaskMapping>();
  const dropped: Dropped[] = [];

  for (const result of data.results) {
    const taskId = isObject(result) && typeof result.taskId === 'string' ? result.taskId : '';
    if (!wanted.has(taskId)) {
      dropped.push({ part: 'task', taskId: taskId || undefined, reason: 'not in this batch' });
      continue;
    }
    if (byTask.has(taskId)) {
      dropped.push({ part: 'task', taskId, reason: 'answered twice' });
      continue;
    }
    const answer = result as Json;
    const drop = (item: Omit<Dropped, 'taskId'>) => dropped.push({ ...item, taskId });
    const targets = checkTargets(list(answer.targets), lookup, drop);
    targets
      .slice(maxTargets)
      .forEach((target) =>
        drop({ part: 'target', path: target.path, name: target.symbol, reason: 'over the limit' }),
      );
    const subtasks = list(answer.suggestedSubtasks)
      .map(text)
      .filter((s): s is string => s !== undefined);
    const question = text(answer.clarificationQuestion);
    byTask.set(taskId, {
      taskId,
      targets: targets.slice(0, maxTargets),
      newCode: checkNewCode(list(answer.newCode), lookup, drop),
      brief: text(answer.brief) ?? '',
      ...(subtasks.length > 0 ? { suggestedSubtasks: subtasks } : {}),
      ...(question ? { clarificationQuestion: question } : {}),
      mappedAt,
      indexVersion: options.index.version,
    });
  }

  return {
    mappings: options.taskIds.flatMap((id) => byTask.get(id) ?? []),
    missingTaskIds: options.taskIds.filter((id) => !byTask.has(id)),
    dropped,
  };
}

export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export type Drop = (item: Omit<Dropped, 'taskId'>) => void;

/**
 * Checks each target, fills in symbol lines from the index, merges targets on
 * the same path and symbol, and sorts them by confidence (highest first).
 */
export function checkTargets(raw: unknown[], lookup: IndexLookup, drop: Drop): Target[] {
  const kept = new Map<string, Target>();
  for (const item of raw) {
    const path = isObject(item) ? text(item.path) : undefined;
    const file = path ? lookup.file(path) : undefined;
    if (!isObject(item) || !file) {
      drop({ part: 'target', path, reason: 'not a file in the index', raw: item });
      continue;
    }
    const name = text(item.symbol);
    const symbol = name ? lookup.symbol(file, name) : undefined;
    if (name && !symbol) {
      drop({
        part: 'target',
        path: file.path,
        name,
        reason: 'no such symbol in the file',
        raw: item,
      });
      continue;
    }
    const score = confidence(item.confidence);
    if (score === undefined) {
      drop({ part: 'target', path: file.path, name, reason: 'no confidence' });
      continue;
    }
    const lines = lineRange(item.startLine, item.endLine);
    if (lines && !(inFile(file, lines.startLine) && inFile(file, lines.endLine))) {
      drop({ part: 'target', path: file.path, name, reason: 'lines outside the file', raw: item });
      continue;
    }

    let chunk: Chunk | undefined;
    if (symbol) {
      // The index decides a symbol's lines; the AI may narrow them to lines inside it.
      const inside =
        lines && lines.startLine >= symbol.startLine && lines.endLine <= symbol.endLine;
      chunk = {
        startLine: inside ? lines.startLine : symbol.startLine,
        endLine: inside ? lines.endLine : symbol.endLine,
        symbolName: symbol.name,
      };
    } else if (lines) {
      chunk = lines;
    }

    const key = `${file.path}\n${symbol?.name ?? ''}`;
    const existing = kept.get(key);
    if (existing) {
      existing.confidence = Math.max(existing.confidence, score);
      existing.chunks = mergeChunks(existing.chunks, chunk);
      continue;
    }
    kept.set(key, {
      path: file.path,
      ...(symbol ? { symbol: symbol.name } : {}),
      chunks: chunk ? [chunk] : [],
      confidence: score,
      reason: text(item.reason) ?? '',
    });
  }
  return [...kept.values()].sort((a, b) => b.confidence - a.confidence);
}

/** A line range from the reply. One end alone means that one line; a reversed range is invalid. */
function lineRange(start: unknown, end: unknown): Chunk | undefined {
  const first = integer(start) ?? integer(end);
  const last = integer(end) ?? integer(start);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  return first <= last ? { startLine: first, endLine: last } : { startLine: 0, endLine: 0 };
}

/** Adds a chunk to a target's chunks. Empty chunks means the whole file, which covers any range. */
function mergeChunks(chunks: Chunk[], chunk: Chunk | undefined): Chunk[] {
  if (chunks.length === 0 || !chunk) {
    return [];
  }
  const same = chunks.some((c) => c.startLine === chunk.startLine && c.endLine === chunk.endLine);
  return same ? chunks : [...chunks, chunk].sort((a, b) => a.startLine - b.startLine);
}

/** Checks each piece of new code and the places that will use it. Used by the re-check too. */
export function checkNewCode(raw: unknown[], lookup: IndexLookup, drop: Drop): NewCode[] {
  const kept = new Map<string, NewCode>();
  for (const item of raw) {
    const name = isObject(item) ? text(item.name) : undefined;
    const rawPath = isObject(item) ? text(item.path) : undefined;
    const kind = isObject(item) ? item.kind : undefined;
    const fail = (reason: string, path = rawPath) =>
      drop({ part: 'newCode', path, name, reason, raw: item });
    if (!isObject(item) || (kind !== 'function' && kind !== 'file')) {
      fail('not a new function or file');
      continue;
    }
    if (!name || !rawPath) {
      fail('no name or path');
      continue;
    }
    const score = confidence(item.confidence);
    if (score === undefined) {
      fail('no confidence');
      continue;
    }

    let placed: Pick<NewCode, 'path' | 'afterSymbol' | 'line'>;
    if (kind === 'function') {
      const file = lookup.file(rawPath);
      if (!file) {
        fail('not a file in the index');
        continue;
      }
      if (file.symbols.some((s) => s.name === name)) {
        fail('already exists in the file', file.path);
        continue;
      }
      const afterName = text(item.afterSymbol);
      const after = afterName ? lookup.symbol(file, afterName) : undefined;
      const given = integer(item.line);
      // A new function may also start on the line after the last one.
      const endLine = file.lineCount === undefined ? undefined : file.lineCount + 1;
      const line =
        given !== undefined && given >= 1 && (endLine === undefined || given <= endLine)
          ? given
          : after
            ? after.endLine + 1
            : endLine;
      placed = {
        path: file.path,
        ...(after ? { afterSymbol: after.name } : {}),
        ...(line !== undefined ? { line } : {}),
      };
    } else {
      const path = normalizePath(rawPath);
      const folder = path?.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (!path) {
        fail('not a usable path');
        continue;
      }
      if (lookup.file(path)) {
        fail('the file already exists', path);
        continue;
      }
      if (isPrivateFile(path)) {
        fail('looks like a secret file', path);
        continue;
      }
      if (!lookup.hasFolder(folder)) {
        fail('its folder does not exist', path);
        continue;
      }
      placed = { path };
    }

    const key = `${kind}\n${placed.path}\n${name}`;
    if (kept.has(key)) {
      continue;
    }
    kept.set(key, {
      kind,
      ...placed,
      name,
      ...(text(item.signature) ? { signature: text(item.signature) } : {}),
      purpose: text(item.purpose) ?? '',
      usedIn: checkUsePlaces(list(item.usedIn), lookup, (reason, raw, path, symbol) =>
        drop({
          part: 'usedIn',
          path,
          name: symbol ?? name,
          reason,
          raw,
          parent: { kind, path: placed.path, name },
        }),
      ),
      confidence: score,
    });
  }
  return [...kept.values()].sort((a, b) => b.confidence - a.confidence);
}

/** Checks the places that will use a piece of new code. Used by the re-check too. */
export function checkUsePlaces(
  raw: unknown[],
  lookup: IndexLookup,
  fail: (reason: string, raw: unknown, path?: string, symbol?: string) => void,
): UsePlace[] {
  const places: UsePlace[] = [];
  for (const item of raw) {
    const path = isObject(item) ? text(item.path) : undefined;
    const file = path ? lookup.file(path) : undefined;
    if (!isObject(item) || !file) {
      fail('not a file in the index', item, path);
      continue;
    }
    const name = text(item.symbol);
    const symbol = name ? lookup.symbol(file, name) : undefined;
    if (name && !symbol) {
      fail('no such symbol in the file', item, file.path, name);
      continue;
    }
    const given = integer(item.line);
    const line = given !== undefined && inFile(file, given) ? given : symbol?.startLine;
    const call = text(item.call);
    places.push({
      path: file.path,
      ...(symbol ? { symbol: symbol.name } : {}),
      ...(line !== undefined ? { line } : {}),
      ...(call ? { call } : {}),
      note: text(item.note) ?? '',
    });
  }
  return places;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * One line for the Output panel, e.g. "Mapped 7 of 8 tasks (no answer for
 * T-3). Dropped 2 targets: 1 not a file in the index, 1 lines outside the file."
 */
export function describeValidation(result: ValidationResult): string {
  const asked = result.mappings.length + result.missingTaskIds.length;
  let line = `Mapped ${result.mappings.length} of ${plural(asked, 'task')}`;
  if (result.missingTaskIds.length > 0) {
    line += ` (no answer for ${result.missingTaskIds.join(', ')})`;
  }
  line += '.';
  const parts: [DroppedPart, string][] = [
    ['target', 'target'],
    ['newCode', 'piece of new code'],
    ['usedIn', 'use place'],
    ['task', 'extra answer'],
  ];
  for (const [part, label] of parts) {
    const items = result.dropped.filter((d) => d.part === part);
    if (items.length === 0) {
      continue;
    }
    const reasons = new Map<string, number>();
    items.forEach((d) => reasons.set(d.reason, (reasons.get(d.reason) ?? 0) + 1));
    const why = [...reasons].map(([reason, n]) => `${n} ${reason}`).join(', ');
    const noun =
      label === 'piece of new code'
        ? plural(items.length, label, 'pieces of new code')
        : plural(items.length, label);
    line += ` Dropped ${noun}: ${why}.`;
  }
  return line;
}
