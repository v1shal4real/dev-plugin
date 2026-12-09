import { parse } from 'papaparse';
import { rowsToTasks } from './rows';
import type { RowsToTasksOptions } from './rows';
import type { ParseResult } from './types';

const BYTE_ORDER_MARK = 0xfeff;

function stripByteOrderMark(text: string): string {
  return text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
}

export type CsvParseOptions = Pick<RowsToTasksOptions, 'columns'>;

/**
 * Parses CSV text into tasks. The delimiter (comma, semicolon, tab or pipe) is
 * detected automatically, and quoted fields may contain delimiters, quotes ("")
 * and line breaks.
 */
export function parseCsv(text: string, options: CsvParseOptions = {}): ParseResult {
  const { data, errors } = parse<string[]>(stripByteOrderMark(text), {
    skipEmptyLines: false,
  });

  const rowErrors = new Map<number, string>();
  for (const error of errors) {
    // Papa reports a single-column file as an undetectable delimiter; that is not a problem.
    if (error.type !== 'Delimiter' && error.row !== undefined && !rowErrors.has(error.row)) {
      rowErrors.set(error.row, `Could not read row: ${error.message}`);
    }
  }

  return rowsToTasks(data, { ...options, rowErrors });
}
