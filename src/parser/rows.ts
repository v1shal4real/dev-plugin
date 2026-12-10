import { detectColumns } from './columns';
import { TaskImportError } from './errors';
import type { ColumnMapping, ParsedTask, ParseResult, SkippedRow, TaskField } from './types';

export interface RowsToTasksOptions {
  /** Use this column mapping instead of detecting it from the header row. */
  columns?: ColumnMapping;
  /** Rows (0-based index into `rows`) the file reader could not read, with the reason. */
  rowErrors?: ReadonlyMap<number, string>;
}

function cellText(cell: unknown): string {
  return cell === null || cell === undefined ? '' : String(cell).trim();
}

function isBlank(row: readonly unknown[]): boolean {
  return row.every((cell) => cellText(cell) === '');
}

/**
 * Turns a grid of cells (first non-blank row = headers) into tasks.
 * Shared by every file format, so CSV and Excel behave the same way.
 *
 * Blank rows are ignored. Rows without a title, or that could not be read, are
 * skipped and reported in `skipped` so the user can fix them.
 */
export function rowsToTasks(
  rows: readonly (readonly unknown[])[],
  options: RowsToTasksOptions = {},
): ParseResult {
  const headerIndex = rows.findIndex((row) => !isBlank(row));
  if (headerIndex === -1) {
    throw new TaskImportError('EMPTY_FILE', 'The file is empty.');
  }

  const headers = rows[headerIndex].map(cellText);
  const columns = options.columns ?? detectColumns(headers);
  if (columns.title === undefined) {
    const sampleRow = rows.slice(headerIndex + 1).find((row) => !isBlank(row)) ?? [];
    throw new TaskImportError(
      'NO_TITLE_COLUMN',
      `Could not find a title column. Columns found: ${headers.filter(Boolean).join(', ')}.`,
      { headers, sample: headers.map((_, i) => cellText(sampleRow[i])), detected: columns },
    );
  }

  const tasks: ParsedTask[] = [];
  const skipped: SkippedRow[] = [];

  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    const sourceRow = i + 1;

    const rowError = options.rowErrors?.get(i);
    if (rowError) {
      skipped.push({ row: sourceRow, reason: rowError });
      continue;
    }
    if (isBlank(row)) {
      continue;
    }

    const read = (field: TaskField): string | undefined => {
      const index = columns[field];
      const text = index === undefined ? '' : cellText(row[index]);
      return text === '' ? undefined : text;
    };

    const title = read('title');
    if (!title) {
      skipped.push({ row: sourceRow, reason: 'Missing title' });
      continue;
    }

    const task: ParsedTask = { sourceRow, title };
    const sourceId = read('sourceId');
    const expectedOutcome = read('expectedOutcome');
    const acceptanceCriteria = read('acceptanceCriteria');
    const notes = read('notes');
    if (sourceId) {
      task.sourceId = sourceId;
    }
    if (expectedOutcome) {
      task.expectedOutcome = expectedOutcome;
    }
    if (acceptanceCriteria) {
      task.acceptanceCriteria = acceptanceCriteria;
    }
    if (notes) {
      task.notes = notes;
    }
    tasks.push(task);
  }

  return { tasks, skipped, headers, columns };
}
