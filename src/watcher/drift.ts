import type { Chunk, CodeIndex, CodeSymbol, IndexedFile, Target, TaskStatus } from '../models';
import { getLogger } from '../logger';
import type { BoardStore, MappingStore, TaskStore } from '../store';

/** What happened to a target after its file changed. */
export interface FollowedTarget {
  target: Target;
  /** Why the place can't be found any more; the target keeps its old lines. */
  lost?: string;
}

/**
 * Follows a target into the new version of its file (spec: UC5, line drift).
 * Each chunk that belongs to a symbol moves with it: a chunk that covered the
 * whole symbol takes the symbol's new lines, a narrower one moves by as many
 * lines as the symbol did and stays inside it. If a symbol is gone (renamed or
 * deleted) or the file is gone, the target is marked `missing`. Resolves to
 * undefined when nothing changed or it can't tell: the file is unchanged, its
 * symbols couldn't be read, or (when `canTellGone` is false) it may only look
 * gone because indexing stopped early.
 */
export function followTarget(
  target: Target,
  before: IndexedFile | undefined,
  after: IndexedFile | undefined,
  canTellGone: boolean,
): FollowedTarget | undefined {
  if (!after) {
    if (!canTellGone) {
      return undefined;
    }
    const lost = `${target.path} no longer exists`;
    return target.missing === lost ? undefined : { target: { ...target, missing: lost }, lost };
  }
  const unchanged = before?.contentHash === after.contentHash && !target.missing;
  if (unchanged || after.source === 'none') {
    return undefined;
  }

  const missingSymbol = [target.symbol, ...target.chunks.map((c) => c.symbolName)].find(
    (name) => name !== undefined && !after.symbols.some((s) => s.name === name),
  );
  if (missingSymbol) {
    const lost = `${missingSymbol} is no longer in ${target.path}`;
    return target.missing === lost ? undefined : { target: { ...target, missing: lost }, lost };
  }

  const chunks = target.chunks.map((chunk) => followChunk(chunk, target.symbol, before, after));
  const { missing: _wasMissing, ...rest } = target;
  const followed: Target = { ...rest, chunks };
  return JSON.stringify(followed) === JSON.stringify(target) ? undefined : { target: followed };
}

function followChunk(
  chunk: Chunk,
  targetSymbol: string | undefined,
  before: IndexedFile | undefined,
  after: IndexedFile,
): Chunk {
  const name = chunk.symbolName ?? targetSymbol;
  const now = name && findSymbol(after, name, chunk.startLine);
  if (!now) {
    // Plain lines with no symbol to follow keep their numbers.
    return chunk;
  }
  const then = before && findSymbol(before, name, chunk.startLine);
  const whole = !then || (chunk.startLine <= then.startLine && chunk.endLine >= then.endLine);
  if (whole) {
    return { ...chunk, startLine: now.startLine, endLine: now.endLine };
  }
  const shift = now.startLine - then.startLine;
  const startLine = clamp(chunk.startLine + shift, now.startLine, now.endLine);
  const endLine = clamp(chunk.endLine + shift, startLine, now.endLine);
  return { ...chunk, startLine, endLine };
}

/** The symbol with this name; if there are several, the one starting nearest `line`. */
function findSymbol(file: IndexedFile, name: string, line: number): CodeSymbol | undefined {
  let best: CodeSymbol | undefined;
  for (const symbol of file.symbols) {
    if (
      symbol.name === name &&
      (!best || Math.abs(symbol.startLine - line) < Math.abs(best.startLine - line))
    ) {
      best = symbol;
    }
  }
  return best;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Statuses that become Stale when a place is lost; tasks in the workflow keep theirs. */
const STALE_FROM: ReadonlySet<TaskStatus> = new Set(['mapped', 'needs_review']);

export interface DriftServices {
  boards: BoardStore;
  tasks: TaskStore;
  mappings: MappingStore;
}

export interface DriftResult {
  /** Targets whose lines were moved to follow their code. */
  moved: number;
  /** Tasks with a place that can't be found any more. */
  lost: { boardId: string; taskId: string; why: string; becameStale: boolean }[];
}

/**
 * Checks every mapping on every board against a new index (spec: UC5). Lines
 * that moved are updated; a task whose mapped symbol or file is gone gets a
 * note saying so and, if it is Mapped or Needs Review, becomes Stale. Tasks
 * being mapped are left alone, since the run will replace their mapping.
 * `unreadable` lists files that couldn't be read this time, so they don't
 * look deleted; `canTellGone` is false when indexing stopped early.
 */
export async function checkDrift(
  services: DriftServices,
  previous: CodeIndex | undefined,
  current: CodeIndex,
  options: { unreadable?: ReadonlySet<string>; canTellGone: boolean },
): Promise<DriftResult> {
  const result: DriftResult = { moved: 0, lost: [] };
  const before = new Map(previous?.files.map((file) => [file.path, file]));
  const after = new Map(current.files.map((file) => [file.path, file]));

  for (const board of services.boards.list()) {
    const changed = [];
    for (const task of services.tasks.list(board.id)) {
      const mapping = services.mappings.get(board.id, task.id);
      if (!mapping || task.status === 'mapping') {
        continue;
      }
      const lost: string[] = [];
      let touched = false;
      const targets = mapping.targets.map((target) => {
        if (options.unreadable?.has(target.path)) {
          return target;
        }
        const followed = followTarget(
          target,
          before.get(target.path),
          after.get(target.path),
          options.canTellGone,
        );
        if (!followed) {
          return target;
        }
        touched = true;
        if (followed.lost) {
          lost.push(followed.lost);
        } else {
          result.moved++;
        }
        return followed.target;
      });
      if (!touched) {
        continue;
      }
      changed.push({ ...mapping, targets, indexVersion: current.version });
      if (lost.length > 0) {
        const why = `${lost.join('; ')}. Map the task again to find its code.`;
        const becameStale = STALE_FROM.has(task.status);
        await services.tasks.update(board.id, task.id, {
          ...(becameStale ? { status: 'stale' as const } : {}),
          mappingNote: why,
        });
        result.lost.push({ boardId: board.id, taskId: task.id, why, becameStale });
      }
    }
    await services.mappings.save(board.id, changed);
  }
  return result;
}

/** One line for the log, e.g. "Followed 3 moved places; 1 task lost a place (1 now Stale)." */
export function describeDrift(result: DriftResult): string {
  const parts: string[] = [];
  if (result.moved > 0) {
    parts.push(`Followed ${result.moved} moved ${result.moved === 1 ? 'place' : 'places'}`);
  }
  if (result.lost.length > 0) {
    const stale = result.lost.filter((entry) => entry.becameStale).length;
    const tasks =
      result.lost.length === 1 ? '1 task lost a place' : `${result.lost.length} tasks lost a place`;
    parts.push(stale > 0 ? `${tasks} (${stale} now Stale)` : tasks);
  }
  return parts.length > 0 ? `${parts.join('; ')}.` : '';
}

/** Runs `checkDrift` and logs what moved and which tasks lost a place. */
export async function followMappedPlaces(...args: Parameters<typeof checkDrift>): Promise<void> {
  const drift = await checkDrift(...args);
  const summary = describeDrift(drift);
  if (summary) {
    getLogger().info(`Mapped places: ${summary}`);
  }
  for (const { taskId, why, becameStale } of drift.lost) {
    getLogger().warn(`Task ${taskId}: ${why}${becameStale ? ' Now Stale.' : ''}`);
  }
}
