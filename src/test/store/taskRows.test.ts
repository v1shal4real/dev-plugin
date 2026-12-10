import * as assert from 'assert';
import type { ParsedTask } from '../../parser';
import { splitCriteria, taskIdFor } from '../../store';

const row = (sourceRow: number, title: string, sourceId?: string): ParsedTask =>
  sourceId ? { sourceRow, title, sourceId } : { sourceRow, title };

suite('Task rows', () => {
  test('splits acceptance criteria by line, or by semicolon on one line', () => {
    assert.deepStrictEqual(
      splitCriteria('Returns 429 after 5 attempts; counter resets after window'),
      ['Returns 429 after 5 attempts', 'counter resets after window'],
    );
    assert.deepStrictEqual(splitCriteria('- First; still first\n\n2. Second\n• Third'), [
      'First; still first',
      'Second',
      'Third',
    ]);
    assert.deepStrictEqual(splitCriteria(' ; '), []);
  });

  test('uses the ID column when there is one', () => {
    assert.strictEqual(taskIdFor(row(2, 'Anything', 'TM-1'), new Set()), 'TM-1');
  });

  test('otherwise hashes the title, the same way every time', () => {
    const id = taskIdFor(row(2, 'Add rate limiting'), new Set());
    assert.match(id, /^T-[0-9a-f]{8}$/);
    assert.strictEqual(taskIdFor(row(9, '  add   RATE limiting '), new Set()), id);
    assert.notStrictEqual(taskIdFor(row(2, 'Something else'), new Set()), id);
  });

  test('keeps IDs unique when an ID or a title repeats', () => {
    const first = taskIdFor(row(2, 'Same title'), new Set());
    const second = taskIdFor(row(5, 'Same title'), new Set([first]));
    assert.notStrictEqual(second, first);
    assert.strictEqual(taskIdFor(row(5, 'Same title'), new Set([first])), second);

    assert.strictEqual(taskIdFor(row(7, 'x', 'TM-1'), new Set(['TM-1'])), 'TM-1 (row 7)');
  });
});
