export type TaskImportErrorCode =
  'EMPTY_FILE' | 'NO_TITLE_COLUMN' | 'SHEET_NOT_FOUND' | 'UNREADABLE_FILE' | 'UNSUPPORTED_FILE';

/** A problem with the file as a whole, as opposed to a single bad row. */
export class TaskImportError extends Error {
  constructor(
    readonly code: TaskImportErrorCode,
    message: string,
    /** Header row of the file, when it was found. Lets the caller offer manual column mapping. */
    readonly headers: readonly string[] = [],
  ) {
    super(message);
    this.name = 'TaskImportError';
  }
}
