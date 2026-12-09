import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { utils, write } from 'xlsx';
import type { BookType } from 'xlsx';
import { TaskImportError, openExcel, openTaskFile, parseTaskFile } from '../../parser';
import type { TaskImportErrorCode } from '../../parser';

const SAMPLE_DIR = path.resolve(__dirname, '../../../sample');

interface SheetSpec {
  name: string;
  rows: unknown[][];
  /** Top-left cell of the data, e.g. "B3". Defaults to A1. */
  origin?: string;
  hidden?: boolean;
}

/** Builds a workbook in memory and returns its file bytes. */
function workbook(sheets: SheetSpec[], bookType: BookType = 'xlsx'): Uint8Array {
  const book = utils.book_new();
  for (const { name, rows, origin = 'A1' } of sheets) {
    const sheet = utils.aoa_to_sheet([]);
    utils.sheet_add_aoa(sheet, rows, { origin, cellDates: true });
    utils.book_append_sheet(book, sheet, name);
  }
  book.Workbook = { Sheets: sheets.map(({ hidden }) => ({ Hidden: hidden ? 1 : 0 })) };
  return new Uint8Array(write(book, { type: 'array', bookType }) as ArrayBuffer);
}

function failsWith(code: TaskImportErrorCode) {
  return (error: unknown) => error instanceof TaskImportError && error.code === code;
}

suite('Parser: Excel', () => {
  test('the sample workbook reads the same 20 tasks as the sample CSV', () => {
    const file = openTaskFile('tasks.xlsx', fs.readFileSync(path.join(SAMPLE_DIR, 'tasks.xlsx')));
    const fromCsv = parseTaskFile('tasks.csv', fs.readFileSync(path.join(SAMPLE_DIR, 'tasks.csv')));

    assert.deepStrictEqual(file.sheets, ['Tasks', 'Read Me']);
    const result = file.parse({ sheet: 'Tasks' });
    assert.strictEqual(result.tasks.length, 20);
    assert.deepStrictEqual(result.skipped, []);
    assert.deepStrictEqual(result.tasks, fromCsv.tasks);
  });

  test('reads the first sheet with data when no sheet is given', () => {
    const bytes = fs.readFileSync(path.join(SAMPLE_DIR, 'tasks.xlsx'));
    assert.strictEqual(parseTaskFile('tasks.xlsx', bytes).tasks.length, 20);
  });

  test('a sheet without a title column reports its headers', () => {
    const bytes = fs.readFileSync(path.join(SAMPLE_DIR, 'tasks.xlsx'));
    assert.throws(
      () => openTaskFile('tasks.xlsx', bytes).parse({ sheet: 'Read Me' }),
      failsWith('NO_TITLE_COLUMN'),
    );
  });

  test('reads old-style .xls workbooks', () => {
    const bytes = workbook(
      [
        {
          name: 'Backlog',
          rows: [
            ['Key', 'Summary'],
            ['A-1', 'Café menu'],
          ],
        },
      ],
      'biff8',
    );
    const result = parseTaskFile('legacy.XLS', bytes);
    assert.deepStrictEqual(result.tasks, [{ sourceRow: 2, sourceId: 'A-1', title: 'Café menu' }]);
  });

  test('lists only visible sheets that hold data', () => {
    const bytes = workbook([
      { name: 'Cover', rows: [] },
      { name: 'Sprint 1', rows: [['Title'], ['One']] },
      { name: 'Lookups', rows: [['x']], hidden: true },
      { name: 'Sprint 2', rows: [['Title'], ['Two']] },
    ]);
    const file = openExcel(bytes);

    assert.deepStrictEqual(file.sheets, ['Sprint 1', 'Sprint 2']);
    assert.strictEqual(file.parse().tasks[0].title, 'One');
    assert.strictEqual(file.parse({ sheet: 'Sprint 2' }).tasks[0].title, 'Two');
    assert.throws(() => file.parse({ sheet: 'Lookups' }), failsWith('SHEET_NOT_FOUND'));
    assert.throws(() => file.parse({ sheet: 'Nope' }), failsWith('SHEET_NOT_FOUND'));
  });

  test('row numbers match the sheet when the table does not start at A1', () => {
    const bytes = workbook([
      {
        name: 'Tasks',
        origin: 'B3',
        rows: [['Title', 'Notes'], ['First', 'a'], [], [null, 'orphan'], ['Second']],
      },
    ]);
    const result = parseTaskFile('tasks.xlsx', bytes);

    assert.deepStrictEqual(
      result.tasks.map((t) => [t.sourceRow, t.title]),
      [
        [4, 'First'],
        [7, 'Second'],
      ],
    );
    assert.deepStrictEqual(result.skipped, [{ row: 6, reason: 'Missing title' }]);
  });

  test('numbers, dates and line breaks come through as displayed text', () => {
    const bytes = workbook([
      {
        name: 'Tasks',
        rows: [
          ['ID', 'Title', 'Notes'],
          [42, 'Due date', new Date(2026, 11, 16)],
          [43, 'Two lines', 'first\nsecond'],
        ],
      },
    ]);
    const [due, twoLines] = parseTaskFile('tasks.xlsx', bytes).tasks;

    assert.strictEqual(due.sourceId, '42');
    assert.strictEqual(due.notes, '12/16/26');
    assert.strictEqual(twoLines.notes, 'first\nsecond');
  });

  test('a workbook with no data is reported as empty', () => {
    assert.throws(
      () => parseTaskFile('empty.xlsx', workbook([{ name: 'Sheet1', rows: [] }])),
      failsWith('EMPTY_FILE'),
    );
  });

  test('a damaged workbook is reported as unreadable', () => {
    const truncatedZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02, 0x03]);
    assert.throws(() => parseTaskFile('broken.xlsx', truncatedZip), failsWith('UNREADABLE_FILE'));
  });

  test('CSV files have no sheets to choose from', () => {
    assert.deepStrictEqual(openTaskFile('t.csv', new TextEncoder().encode('Title\nx')).sheets, []);
  });
});
