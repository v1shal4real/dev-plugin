export type TaskImportErrorCode =
  'EMPTY_FILE' | 'NO_TITLE_COLUMN' | 'SHEET_NOT_FOUND' | 'UNREADABLE_FILE' | 'UNSUPPORTED_FILE';

import type { HeaderRow } from './types';

/** A problem with the file as a whole, as opposed to a single bad row. */
export class TaskImportError extends Error {
  constructor(
    readonly code: TaskImportErrorCode,
    message: string,
    /** Set for NO_TITLE_COLUMN, so the caller can let the user map the columns by hand. */
    readonly headerRow?: HeaderRow,
  ) {
    super(message);
    this.name = 'TaskImportError';
  }
}
