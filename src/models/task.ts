/** Where a task is in its lifecycle (spec: Appendix A and the status workflow, Figure 5). */
export const TASK_STATUSES = [
  'not_mapped',
  'mapping',
  'mapped',
  'needs_review',
  'failed',
  'to_do',
  'in_development',
  'in_review',
  'done',
  'stale',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

/** How each status is written in the UI. */
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  not_mapped: 'Not Mapped',
  mapping: 'Mapping',
  mapped: 'Mapped',
  needs_review: 'Needs Review',
  failed: 'Failed',
  to_do: 'To Do',
  in_development: 'In Development',
  in_review: 'In Review',
  done: 'Done',
  stale: 'Stale',
};

/** Status of a newly imported task: it has not been mapped to code yet. */
export const INITIAL_TASK_STATUS: TaskStatus = 'not_mapped';

/** One task on a work board (spec: Appendix A). */
export interface Task {
  /** From the file's ID column, otherwise a hash of the title. Unique within its board. */
  id: string;
  /** The work board the task belongs to. */
  boardId: string;
  title: string;
  expectedOutcome?: string;
  /** One entry per criterion. */
  acceptanceCriteria?: string[];
  notes?: string;
  /** Row in the source file, 1-based, counting the header as row 1. */
  sourceRow: number;
  status: TaskStatus;
  assignee?: string;
  /** 0 to 100, from the AI progress tracker. */
  progress: number;
  lastProgressNote?: string;
  /** ISO 8601. */
  lastProgressAt?: string;
  /** Why the last mapping needs review or failed, in plain words. Cleared when mapped. */
  mappingNote?: string;
}

/** Fields that can be changed on an existing task. ID, board and source row are fixed. */
export type TaskChanges = Partial<Omit<Task, 'id' | 'boardId' | 'sourceRow'>>;

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && (TASK_STATUSES as readonly string[]).includes(value);
}

const isOptionalString = (value: unknown) => value === undefined || typeof value === 'string';

/** Checks the shape of a task read back from storage. */
export function isTask(value: unknown): value is Task {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const task = value as Record<string, unknown>;
  return (
    typeof task.id === 'string' &&
    typeof task.boardId === 'string' &&
    typeof task.title === 'string' &&
    typeof task.sourceRow === 'number' &&
    isTaskStatus(task.status) &&
    typeof task.progress === 'number' &&
    isOptionalString(task.expectedOutcome) &&
    isOptionalString(task.notes) &&
    isOptionalString(task.assignee) &&
    isOptionalString(task.lastProgressNote) &&
    isOptionalString(task.lastProgressAt) &&
    isOptionalString(task.mappingNote) &&
    (task.acceptanceCriteria === undefined ||
      (Array.isArray(task.acceptanceCriteria) &&
        task.acceptanceCriteria.every((c) => typeof c === 'string')))
  );
}
