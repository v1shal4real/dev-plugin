/**
 * Task parser
 *
 * Reads CSV (papaparse) and Excel (SheetJS) task files, detects columns, validates rows and produces Task[].
 * Pure TypeScript with no vscode imports, so it can be unit-tested and reused (e.g. by the MCP server).
 */
export { assignColumn, columnLetter, detectColumns, normalizeHeader } from './columns';
export { parseCsv } from './csvParser';
export type { CsvParseOptions } from './csvParser';
export { decodeText } from './decode';
export { openExcel } from './excelParser';
export type { ExcelParseOptions, ExcelWorkbook } from './excelParser';
export { TaskImportError } from './errors';
export type { TaskImportErrorCode } from './errors';
export { rowsToTasks } from './rows';
export { summarizeImport } from './summary';
export type { ImportSummary } from './summary';
export { SUPPORTED_EXTENSIONS, openTaskFile, parseTaskFile } from './taskFile';
export type { TaskFile, TaskFileParseOptions } from './taskFile';
export { FIELD_LABELS, TASK_FIELDS } from './types';
export type {
  ColumnMapping,
  HeaderRow,
  ParsedTask,
  ParseResult,
  SkippedRow,
  TaskField,
} from './types';
