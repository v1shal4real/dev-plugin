import { parseCsv } from './csvParser';
import { decodeText } from './decode';
import { TaskImportError } from './errors';
import { openExcel } from './excelParser';
import type { ColumnMapping, ParseResult } from './types';

/** File extensions the importer accepts (lower-case, without the dot). */
export const SUPPORTED_EXTENSIONS = ['csv', 'xlsx', 'xls'] as const;

export interface TaskFileParseOptions {
  /** Use this column mapping instead of detecting it from the header row. */
  columns?: ColumnMapping;
  /** Sheet to read from a workbook. Defaults to the first sheet with data; ignored for CSV. */
  sheet?: string;
}

/** A task file that has been opened but not yet turned into tasks. */
export interface TaskFile {
  /** Sheets that hold data, in workbook order. Empty for formats without sheets (CSV). */
  readonly sheets: readonly string[];
  parse(options?: TaskFileParseOptions): ParseResult;
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? '' : fileName.slice(dot + 1).toLowerCase();
}

/**
 * Opens a task file of any supported type, choosing the reader from its extension.
 * Check `sheets` to let the user choose a sheet before calling `parse`.
 */
export function openTaskFile(fileName: string, bytes: Uint8Array): TaskFile {
  switch (extensionOf(fileName)) {
    case 'csv': {
      const text = decodeText(bytes);
      return { sheets: [], parse: ({ columns } = {}) => parseCsv(text, { columns }) };
    }
    case 'xlsx':
    case 'xls':
      return openExcel(bytes);
    default:
      throw new TaskImportError(
        'UNSUPPORTED_FILE',
        `${fileName} is not a supported task file. Use: ${SUPPORTED_EXTENSIONS.map((e) => `.${e}`).join(', ')}.`,
      );
  }
}

/** Parses a task file in one step, reading the first sheet with data from a workbook. */
export function parseTaskFile(
  fileName: string,
  bytes: Uint8Array,
  options: TaskFileParseOptions = {},
): ParseResult {
  return openTaskFile(fileName, bytes).parse(options);
}
