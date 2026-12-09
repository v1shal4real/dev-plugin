import type { ParseResult } from './types';

export interface ImportSummary {
  /** One line for a notification, e.g. "Imported 18 tasks from tasks.csv. 2 rows skipped." */
  message: string;
  /** One line per skipped row, e.g. "Row 7: Missing title". */
  details: string[];
}

function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

export function summarizeImport(fileName: string, result: ParseResult): ImportSummary {
  const { tasks, skipped } = result;
  const head =
    tasks.length > 0
      ? `Imported ${count(tasks.length, 'task')} from ${fileName}.`
      : `No tasks found in ${fileName}.`;
  const tail = skipped.length > 0 ? ` ${count(skipped.length, 'row')} skipped.` : '';

  return {
    message: head + tail,
    details: skipped.map(({ row, reason }) => `Row ${row}: ${reason}`),
  };
}
