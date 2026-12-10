/** Task fields the importer understands. Only `title` is required. */
export const TASK_FIELDS = [
  'sourceId',
  'title',
  'expectedOutcome',
  'acceptanceCriteria',
  'notes',
] as const;

export type TaskField = (typeof TASK_FIELDS)[number];

/** How each field is named to the user. */
export const FIELD_LABELS: Record<TaskField, string> = {
  sourceId: 'ID',
  title: 'Title',
  expectedOutcome: 'Expected outcome',
  acceptanceCriteria: 'Acceptance criteria',
  notes: 'Notes',
};

/** Which column (0-based index) holds each field. */
export type ColumnMapping = Partial<Record<TaskField, number>>;

/** One task read from a spreadsheet row, before it is saved to a board. */
export interface ParsedTask {
  /** Spreadsheet row number, 1-based, counting the header as row 1. */
  sourceRow: number;
  title: string;
  /** The task's own ID from the file (e.g. "TM-12"), if it had one. */
  sourceId?: string;
  expectedOutcome?: string;
  acceptanceCriteria?: string;
  notes?: string;
}

/** A file's header row, with enough context for the user to map its columns by hand. */
export interface HeaderRow {
  headers: string[];
  /** The first data row under the headers (empty if there is none), to show example values. */
  sample: string[];
  /** The columns auto-detection did find. */
  detected: ColumnMapping;
}

export interface SkippedRow {
  /** Spreadsheet row number, 1-based, counting the header as row 1. */
  row: number;
  reason: string;
}

export interface ParseResult {
  tasks: ParsedTask[];
  skipped: SkippedRow[];
  headers: string[];
  columns: ColumnMapping;
}
