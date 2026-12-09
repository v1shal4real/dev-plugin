import { read, utils } from 'xlsx';
import type { WorkBook, WorkSheet } from 'xlsx';
import { TaskImportError } from './errors';
import { rowsToTasks } from './rows';
import type { RowsToTasksOptions } from './rows';
import type { ParseResult } from './types';

export interface ExcelParseOptions extends Pick<RowsToTasksOptions, 'columns'> {
  /** Sheet to read. Defaults to the first sheet that holds data. */
  sheet?: string;
}

export interface ExcelWorkbook {
  /** Visible sheets that hold data, in workbook order. */
  readonly sheets: readonly string[];
  parse(options?: ExcelParseOptions): ParseResult;
}

function hasCells(sheet: WorkSheet | undefined): sheet is WorkSheet {
  return sheet !== undefined && Object.keys(sheet).some((key) => !key.startsWith('!'));
}

function isHidden(workbook: WorkBook, index: number): boolean {
  return Boolean(workbook.Workbook?.Sheets?.[index]?.Hidden);
}

/**
 * Reads a sheet as a grid of display text (numbers and dates as Excel shows them),
 * starting from cell A1 so grid rows match the sheet's own row numbers.
 */
function sheetToRows(sheet: WorkSheet): string[][] {
  const range = utils.decode_range(sheet['!ref'] ?? 'A1');
  range.s = { r: 0, c: 0 };
  return utils.sheet_to_json<string[]>(sheet, {
    header: 1,
    raw: false,
    defval: '',
    blankrows: true,
    range,
  });
}

/** Opens an Excel workbook (.xlsx or .xls). Hidden and empty sheets are left out. */
export function openExcel(bytes: Uint8Array): ExcelWorkbook {
  let workbook: WorkBook;
  try {
    workbook = read(bytes, { type: 'array', cellFormula: false, cellHTML: false });
  } catch (error) {
    const reason = error instanceof Error ? ` (${error.message})` : '';
    throw new TaskImportError(
      'UNREADABLE_FILE',
      `The file could not be read as an Excel workbook${reason}.`,
    );
  }

  const sheets = workbook.SheetNames.filter(
    (name, index) => !isHidden(workbook, index) && hasCells(workbook.Sheets[name]),
  );
  if (sheets.length === 0) {
    throw new TaskImportError('EMPTY_FILE', 'The workbook has no sheets with data.');
  }

  return {
    sheets,
    parse({ sheet = sheets[0], ...options } = {}) {
      if (!sheets.includes(sheet)) {
        throw new TaskImportError(
          'SHEET_NOT_FOUND',
          `There is no sheet named "${sheet}" with data. Sheets: ${sheets.join(', ')}.`,
        );
      }
      return rowsToTasks(sheetToRows(workbook.Sheets[sheet]), options);
    },
  };
}
