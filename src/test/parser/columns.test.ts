import * as assert from 'assert';
import { assignColumn, columnLetter, detectColumns, normalizeHeader } from '../../parser';

suite('Parser: column detection', () => {
  test('normalises headers', () => {
    assert.strictEqual(normalizeHeader('  Task_Title (Required) '), 'task title required');
  });

  test('finds the standard columns', () => {
    const headers = ['ID', 'Title', 'Expected outcome', 'Acceptance criteria', 'Notes'];
    assert.deepStrictEqual(detectColumns(headers), {
      sourceId: 0,
      title: 1,
      expectedOutcome: 2,
      acceptanceCriteria: 3,
      notes: 4,
    });
  });

  test('matches common alternative names in any order', () => {
    const headers = ['Description', 'Summary', 'Issue key', 'Definition of Done'];
    assert.deepStrictEqual(detectColumns(headers), {
      notes: 0,
      title: 1,
      sourceId: 2,
      acceptanceCriteria: 3,
    });
  });

  test('matches headers that contain a known word', () => {
    const headers = ['Task title (required)', 'Acceptance tests'];
    assert.deepStrictEqual(detectColumns(headers), { title: 0, acceptanceCriteria: 1 });
  });

  test('prefers an exact match over a partial one', () => {
    const headers = ['Title notes', 'Title'];
    const columns = detectColumns(headers);
    assert.strictEqual(columns.title, 1);
    assert.strictEqual(columns.notes, 0);
  });

  test('leaves title undefined when nothing matches', () => {
    assert.strictEqual(detectColumns(['Owner', 'Priority']).title, undefined);
  });

  test('names columns with spreadsheet letters', () => {
    assert.deepStrictEqual([0, 4, 25, 26, 27, 51, 52, 701, 702].map(columnLetter), [
      'A',
      'E',
      'Z',
      'AA',
      'AB',
      'AZ',
      'BA',
      'ZZ',
      'AAA',
    ]);
  });

  test('assigns a column to one field only', () => {
    const mapping = { title: 0, notes: 2 };

    assert.deepStrictEqual(assignColumn(mapping, 'sourceId', 1), {
      title: 0,
      notes: 2,
      sourceId: 1,
    });
    assert.deepStrictEqual(assignColumn(mapping, 'sourceId', 2), { title: 0, sourceId: 2 });
    assert.deepStrictEqual(assignColumn(mapping, 'notes', undefined), { title: 0 });
    assert.deepStrictEqual(mapping, { title: 0, notes: 2 }, 'the original is left unchanged');
  });
});
