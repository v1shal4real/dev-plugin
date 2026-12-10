import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import {
  TaskImportError,
  decodeText,
  parseCsv,
  parseTaskFile,
  summarizeImport,
} from '../../parser';

const SAMPLE_CSV = path.resolve(__dirname, '../../../sample/tasks.csv');

suite('Parser: CSV', () => {
  test('parses the 20-task sample file', () => {
    const result = parseTaskFile('tasks.csv', fs.readFileSync(SAMPLE_CSV));

    assert.strictEqual(result.tasks.length, 20);
    assert.deepStrictEqual(result.skipped, []);
    assert.deepStrictEqual(result.tasks[0], {
      sourceRow: 2,
      sourceId: 'TM-1',
      title: 'Add rate limiting to the login endpoint',
      expectedOutcome: 'At most 5 failed attempts per IP per 15 minutes; 429 returned after that',
      acceptanceCriteria:
        'Returns 429 after 5 failed attempts from the same IP within 15 min; counter resets after window',
      notes: 'Use the existing Redis client',
    });
    assert.strictEqual(result.tasks[1].expectedOutcome, 'Profile shows "Last login: <date>"');
    assert.match(result.tasks[2].acceptanceCriteria ?? '', /é, ñ, ü/);
    assert.match(result.tasks[10].notes ?? '', /legal\.\nCoordinate/);
    assert.strictEqual(result.tasks[19].sourceId, 'TM-20');
  });

  test('skips rows without a title and reports their row numbers', () => {
    const csv = 'Title,Notes\nFirst,a\n,orphan note\nSecond,b\n  ,\n';
    const result = parseCsv(csv);

    assert.deepStrictEqual(
      result.tasks.map((t) => [t.sourceRow, t.title]),
      [
        [2, 'First'],
        [4, 'Second'],
      ],
    );
    assert.deepStrictEqual(result.skipped, [{ row: 3, reason: 'Missing title' }]);
  });

  test('ignores blank lines, including before the header', () => {
    const result = parseCsv('\n\nTitle\nOne\n\nTwo\n');
    assert.deepStrictEqual(
      result.tasks.map((t) => [t.sourceRow, t.title]),
      [
        [4, 'One'],
        [6, 'Two'],
      ],
    );
    assert.deepStrictEqual(result.skipped, []);
  });

  for (const [name, delimiter] of [
    ['semicolon', ';'],
    ['tab', '\t'],
    ['pipe', '|'],
  ] as const) {
    test(`detects ${name}-separated files`, () => {
      const csv =
        ['Title', 'Notes'].join(delimiter) + '\n' + ['Fix bug', 'urgent, really'].join(delimiter);
      const result = parseCsv(csv);
      assert.deepStrictEqual(result.tasks, [
        { sourceRow: 2, title: 'Fix bug', notes: 'urgent, really' },
      ]);
    });
  }

  test('handles quoted commas, escaped quotes and line breaks', () => {
    const csv = 'Title,Notes\n"Fix ""save"", then ship","line one\nline two"\n';
    assert.deepStrictEqual(parseCsv(csv).tasks, [
      { sourceRow: 2, title: 'Fix "save", then ship', notes: 'line one\nline two' },
    ]);
  });

  test('trims whitespace and leaves out empty optional fields', () => {
    const result = parseCsv('Title,Notes,ID\n  Spaced  ,   ,\n');
    assert.deepStrictEqual(result.tasks, [{ sourceRow: 2, title: 'Spaced' }]);
  });

  test('strips a UTF-8 byte order mark from the first header', () => {
    const result = parseCsv(String.fromCharCode(0xfeff) + 'Title\nOne\n');
    assert.deepStrictEqual(result.headers, ['Title']);
    assert.strictEqual(result.tasks.length, 1);
  });

  test('uses an explicit column mapping when given one', () => {
    const result = parseCsv('Col A,Col B\nwhat,why\n', { columns: { title: 1, notes: 0 } });
    assert.deepStrictEqual(result.tasks, [{ sourceRow: 2, title: 'why', notes: 'what' }]);
  });

  test('reports a row with an unclosed quote instead of failing the whole file', () => {
    const result = parseCsv('Title\nGood\n"Broken\n');
    assert.deepStrictEqual(
      result.tasks.map((t) => t.title),
      ['Good'],
    );
    assert.strictEqual(result.skipped.length, 1);
    assert.strictEqual(result.skipped[0].row, 3);
    assert.match(result.skipped[0].reason, /^Could not read row/);
  });

  test('throws NO_TITLE_COLUMN with the header row when no title column exists', () => {
    assert.throws(
      () => parseCsv('Owner,Priority,Notes\n\n me ,high\nyou,low,x\n'),
      (error: unknown) => {
        assert.ok(error instanceof TaskImportError);
        assert.strictEqual(error.code, 'NO_TITLE_COLUMN');
        assert.deepStrictEqual(error.headerRow, {
          headers: ['Owner', 'Priority', 'Notes'],
          sample: ['me', 'high', ''],
          detected: { notes: 2 },
        });
        return true;
      },
    );
  });

  test('throws EMPTY_FILE for an empty file', () => {
    assert.throws(
      () => parseCsv('\n\n'),
      (error: unknown) => error instanceof TaskImportError && error.code === 'EMPTY_FILE',
    );
  });

  test('rejects unsupported file types', () => {
    assert.throws(
      () => parseTaskFile('tasks.pdf', new Uint8Array()),
      (error: unknown) => error instanceof TaskImportError && error.code === 'UNSUPPORTED_FILE',
    );
  });

  test('decodes Windows-1252 files so accented names survive', () => {
    const bytes = Uint8Array.from([0x4a, 0x6f, 0x73, 0xe9]); // "José" in Windows-1252
    assert.strictEqual(decodeText(bytes), 'José');
  });
});

suite('Parser: import summary', () => {
  const base = { headers: ['Title'], columns: { title: 0 } };

  test('reports imported tasks only when nothing was skipped', () => {
    const summary = summarizeImport('tasks.csv', {
      ...base,
      tasks: [{ sourceRow: 2, title: 'One' }],
      skipped: [],
    });
    assert.deepStrictEqual(summary, { message: 'Imported 1 task from tasks.csv.', details: [] });
  });

  test('lists every skipped row', () => {
    const summary = summarizeImport('tasks.csv', {
      ...base,
      tasks: [
        { sourceRow: 2, title: 'One' },
        { sourceRow: 4, title: 'Two' },
      ],
      skipped: [
        { row: 3, reason: 'Missing title' },
        { row: 5, reason: 'Missing title' },
      ],
    });
    assert.deepStrictEqual(summary, {
      message: 'Imported 2 tasks from tasks.csv. 2 rows skipped.',
      details: ['Row 3: Missing title', 'Row 5: Missing title'],
    });
  });

  test('says so when no tasks were found', () => {
    const summary = summarizeImport('tasks.csv', {
      ...base,
      tasks: [],
      skipped: [{ row: 2, reason: 'Missing title' }],
    });
    assert.strictEqual(summary.message, 'No tasks found in tasks.csv. 1 row skipped.');
  });
});
