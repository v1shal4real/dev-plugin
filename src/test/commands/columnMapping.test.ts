import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import type * as vscode from 'vscode';
import { describeMapping, pickColumnMapping } from '../../commands/columnMapping';
import type { PickOne } from '../../commands/columnMapping';
import { TaskImportError, openTaskFile } from '../../parser';
import type { HeaderRow, TaskFile } from '../../parser';

const CUSTOM_HEADERS_CSV = path.resolve(__dirname, '../../../sample/tasks-custom-headers.csv');
const IMPORT = '$(check) Import with these columns';

interface Call {
  labels: string[];
  details: (string | undefined)[];
  descriptions: (string | undefined)[];
  placeHolder?: string;
}

/**
 * A stand-in for the QuickPick that chooses items by label, in order.
 * `undefined` in the script means the user pressed Escape.
 */
function scripted(script: (string | undefined)[]): { pick: PickOne; calls: Call[] } {
  const calls: Call[] = [];
  const pick: PickOne = <T extends vscode.QuickPickItem>(
    items: readonly T[],
    options: vscode.QuickPickOptions,
  ) => {
    calls.push({
      labels: items.map((item) => item.label),
      details: items.map((item) => item.detail),
      descriptions: items.map((item) => item.description),
      placeHolder: options.placeHolder,
    });
    assert.ok(script.length > 0, `unexpected extra list: ${options.placeHolder}`);
    const label = script.shift();
    if (label === undefined) {
      return Promise.resolve(undefined);
    }
    const item = items.find((candidate) => candidate.label === label);
    assert.ok(item, `"${label}" is not in the list: ${items.map((i) => i.label).join(' | ')}`);
    return Promise.resolve(item);
  };
  return { pick, calls };
}

function openCustomHeaders(): TaskFile {
  return openTaskFile('tasks-custom-headers.csv', fs.readFileSync(CUSTOM_HEADERS_CSV));
}

function headerRowOf(file: TaskFile): HeaderRow {
  try {
    file.parse();
  } catch (error) {
    if (error instanceof TaskImportError && error.headerRow) {
      return error.headerRow;
    }
    throw error;
  }
  throw new Error('expected the file to have no title column');
}

suite('Column mapping picker', () => {
  test('a CSV with non-standard headers imports with the chosen title column', async () => {
    const file = openCustomHeaders();
    const row = headerRowOf(file);
    assert.deepStrictEqual(row.detected, { sourceId: 0, notes: 4 });

    const { pick } = scripted(['Work item', IMPORT]);
    const columns = await pickColumnMapping(row, 'tasks-custom-headers.csv', pick);
    assert.deepStrictEqual(columns, { title: 1, sourceId: 0, notes: 4 });

    const result = file.parse({ columns });
    assert.strictEqual(result.tasks.length, 5);
    assert.deepStrictEqual(result.skipped, []);
    assert.deepStrictEqual(result.tasks[0], {
      sourceRow: 2,
      sourceId: 'WI-101',
      title: 'Add a dark theme toggle to settings',
      notes: 'Design tokens already exist',
    });
  });

  test('every field can be mapped from the review list', async () => {
    const file = openCustomHeaders();
    const { pick } = scripted([
      'Work item',
      'Expected outcome',
      'What should happen',
      'Acceptance criteria',
      'Done when',
      IMPORT,
    ]);
    const columns = await pickColumnMapping(headerRowOf(file), 'tasks.csv', pick);
    const task = file.parse({ columns }).tasks[1];

    assert.strictEqual(task.title, 'Export a board as CSV');
    assert.strictEqual(task.expectedOutcome, "Leaders can download a board's tasks");
    assert.strictEqual(
      task.acceptanceCriteria,
      'File opens in Excel with ID, title and status columns',
    );
  });

  test('Escape on the title list or the review list cancels', async () => {
    const row = headerRowOf(openCustomHeaders());
    assert.strictEqual(
      await pickColumnMapping(row, 'x.csv', scripted([undefined]).pick),
      undefined,
    );
    assert.strictEqual(
      await pickColumnMapping(row, 'x.csv', scripted(['Work item', undefined]).pick),
      undefined,
    );
  });

  test('Escape on a column list goes back to the review list unchanged', async () => {
    const row = headerRowOf(openCustomHeaders());
    const { pick, calls } = scripted([
      'Work item',
      'Notes',
      undefined,
      'Notes',
      'Not imported',
      IMPORT,
    ]);

    assert.deepStrictEqual(await pickColumnMapping(row, 'x.csv', pick), { title: 1, sourceId: 0 });
    assert.match(calls[2].placeHolder ?? '', /Which column should Notes come from\?/);
    assert.strictEqual(calls[3].descriptions[6], 'Remarks (column E)', 'Notes kept after Escape');
  });

  test('the review list shows every field and its column', async () => {
    const row = headerRowOf(openCustomHeaders());
    const { pick, calls } = scripted(['Work item', IMPORT]);
    await pickColumnMapping(row, 'x.csv', pick);

    const review = calls[1];
    assert.deepStrictEqual(review.labels, [
      IMPORT,
      'Columns',
      'Title (required)',
      'ID',
      'Expected outcome',
      'Acceptance criteria',
      'Notes',
    ]);
    assert.deepStrictEqual(review.descriptions.slice(2), [
      'Work item (column B)',
      'Ref (column A)',
      'Not imported',
      'Not imported',
      'Remarks (column E)',
    ]);
  });

  test('column lists show letters and examples, and protect the title column', async () => {
    const row = headerRowOf(openCustomHeaders());
    const { pick, calls } = scripted(['Work item', 'ID', undefined, IMPORT]);
    await pickColumnMapping(row, 'x.csv', pick);

    const titleList = calls[0];
    assert.deepStrictEqual(titleList.labels, [
      'Ref',
      'Work item',
      'What should happen',
      'Done when',
      'Remarks',
    ]);
    assert.strictEqual(titleList.descriptions[0], 'Column A · now ID');
    assert.strictEqual(titleList.details[1], 'e.g. Add a dark theme toggle to settings');

    const idList = calls[2];
    assert.deepStrictEqual(idList.labels, [
      'Not imported',
      'Ref',
      'What should happen',
      'Done when',
      'Remarks',
    ]);
    assert.strictEqual(idList.descriptions[1], 'Column A · current');
    assert.strictEqual(idList.descriptions[4], 'Column E · now Notes');
  });

  test('unnamed columns are labelled by letter, empty ones left out, long examples cut', async () => {
    const long = 'word '.repeat(30);
    const row: HeaderRow = {
      headers: ['Owner', '', '', 'Due'],
      sample: [long, 'Fix the build', '', ''],
      detected: {},
    };
    const { pick, calls } = scripted(['Column B', IMPORT]);

    assert.deepStrictEqual(await pickColumnMapping(row, 'x.csv', pick), { title: 1 });
    assert.deepStrictEqual(calls[0].labels, ['Owner', 'Column B', 'Due']);
    assert.strictEqual(calls[0].details[0]?.length, 'e.g. '.length + 60);
    assert.ok(calls[0].details[0]?.endsWith('…'));
    assert.strictEqual(calls[0].details[2], undefined);
  });

  test('describes a mapping in one line for the log', () => {
    const row = headerRowOf(openCustomHeaders());
    assert.strictEqual(
      describeMapping(row, { title: 1, sourceId: 0, notes: 4 }),
      'Title ← "Work item" (B), ID ← "Ref" (A), Notes ← "Remarks" (E)',
    );
  });
});
