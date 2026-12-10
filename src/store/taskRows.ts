import { createHash } from 'crypto';
import { INITIAL_TASK_STATUS } from '../models';
import type { Task } from '../models';
import type { ParsedTask } from '../parser';

const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/;

/**
 * Splits an acceptance-criteria cell into one entry per criterion: one per line,
 * or, for a single line, one per semicolon. Bullets and numbering are removed.
 */
export function splitCriteria(text: string): string[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const parts = lines.length > 1 ? lines : text.split(';');
  return parts.map((part) => part.replace(BULLET, '').trim()).filter(Boolean);
}

function titleHash(text: string): string {
  const normalized = text.trim().replace(/\s+/g, ' ').toLowerCase();
  return `T-${createHash('sha256').update(normalized).digest('hex').slice(0, 8)}`;
}

/**
 * The task's ID: its ID column if it has one, otherwise a hash of its title, so
 * re-importing the same file gives the same IDs. When the ID is already taken
 * (a repeated ID, or a duplicate title) the row number is added to keep it unique.
 */
export function taskIdFor(parsed: ParsedTask, taken: ReadonlySet<string>): string {
  const id = parsed.sourceId ?? titleHash(parsed.title);
  if (!taken.has(id)) {
    return id;
  }
  return parsed.sourceId
    ? `${parsed.sourceId} (row ${parsed.sourceRow})`
    : titleHash(`${parsed.title}\n${parsed.sourceRow}`);
}

/**
 * `task` with the fields that come from the file (title, outcome, criteria,
 * notes, row) replaced by `parsed`'s. A cell left empty in the file clears the
 * field. Status, progress and assignee are kept.
 */
export function withFileFields(task: Task, parsed: ParsedTask): Task {
  const next: Task = { ...task, title: parsed.title, sourceRow: parsed.sourceRow };
  delete next.expectedOutcome;
  delete next.acceptanceCriteria;
  delete next.notes;

  const criteria = parsed.acceptanceCriteria ? splitCriteria(parsed.acceptanceCriteria) : [];
  if (parsed.expectedOutcome) {
    next.expectedOutcome = parsed.expectedOutcome;
  }
  if (criteria.length > 0) {
    next.acceptanceCriteria = criteria;
  }
  if (parsed.notes) {
    next.notes = parsed.notes;
  }
  return next;
}

/** A new task for `boardId` from a parsed row. */
export function newTask(parsed: ParsedTask, boardId: string, id: string): Task {
  const blank: Task = {
    id,
    boardId,
    title: '',
    sourceRow: 0,
    status: INITIAL_TASK_STATUS,
    progress: 0,
  };
  return withFileFields(blank, parsed);
}

/** Whether two versions of a task differ in what the file says (the row number aside). */
export function fileContentDiffers(a: Task, b: Task): boolean {
  const content = (task: Task) =>
    JSON.stringify([task.title, task.expectedOutcome, task.acceptanceCriteria, task.notes]);
  return content(a) !== content(b);
}
