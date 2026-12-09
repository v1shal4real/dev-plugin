import { TASK_FIELDS } from './types';
import type { ColumnMapping, TaskField } from './types';

interface FieldAliases {
  /** Header names that match exactly (after normalising). */
  exact: readonly string[];
  /** Words that match when they appear anywhere in a header, e.g. "Task title (required)". */
  contains: readonly string[];
}

const ALIASES: Record<TaskField, FieldAliases> = {
  sourceId: {
    exact: [
      'id',
      'key',
      'task id',
      'issue key',
      'issue id',
      'ticket',
      'ticket id',
      'ref',
      'reference',
    ],
    contains: ['task id', 'issue key', 'ticket id'],
  },
  title: {
    exact: ['title', 'task', 'task title', 'task name', 'summary', 'name', 'story', 'user story'],
    contains: ['title', 'summary'],
  },
  expectedOutcome: {
    exact: [
      'expected outcome',
      'outcome',
      'expected result',
      'expected behaviour',
      'expected behavior',
      'goal',
    ],
    contains: ['outcome', 'expected'],
  },
  acceptanceCriteria: {
    exact: ['acceptance criteria', 'ac', 'criteria', 'definition of done', 'dod'],
    contains: ['acceptance', 'criteria'],
  },
  notes: {
    exact: ['notes', 'note', 'comments', 'comment', 'description', 'details', 'remarks'],
    contains: ['notes', 'comment', 'description'],
  },
};

/** Lower-cases a header and collapses punctuation to single spaces: "Task_Title " → "task title". */
export function normalizeHeader(header: string): string {
  return header
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function containsWords(header: string, words: string): boolean {
  return ` ${header} `.includes(` ${words} `);
}

/**
 * Works out which column holds which task field from the header row.
 * Exact header matches win over partial ones, and each column is used at most once.
 */
export function detectColumns(headers: readonly string[]): ColumnMapping {
  const normalized = headers.map(normalizeHeader);
  const mapping: ColumnMapping = {};
  const used = new Set<number>();

  const assign = (
    aliasesFor: (field: TaskField) => readonly string[],
    matches: typeof containsWords,
  ) => {
    for (const field of TASK_FIELDS) {
      if (mapping[field] !== undefined) {
        continue;
      }
      for (const alias of aliasesFor(field)) {
        const index = normalized.findIndex(
          (header, i) => header !== '' && !used.has(i) && matches(header, alias),
        );
        if (index !== -1) {
          mapping[field] = index;
          used.add(index);
          break;
        }
      }
    }
  };

  assign(
    (field) => ALIASES[field].exact,
    (header, alias) => header === alias,
  );
  assign((field) => ALIASES[field].contains, containsWords);

  return mapping;
}
