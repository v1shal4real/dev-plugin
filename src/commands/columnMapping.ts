import * as vscode from 'vscode';
import { FIELD_LABELS, TASK_FIELDS, assignColumn, columnLetter } from '../parser';
import type { ColumnMapping, HeaderRow, TaskField } from '../parser';

/** Shows a list and resolves to the chosen item. Tests pass their own to script the choices. */
export type PickOne = <T extends vscode.QuickPickItem>(
  items: readonly T[],
  options: vscode.QuickPickOptions,
) => Thenable<T | undefined>;

const showQuickPick: PickOne = (items, options) => vscode.window.showQuickPick(items, options);

/** Fields in the order the review list shows them: the required title first. */
const REVIEW_ORDER: readonly TaskField[] = [
  'title',
  ...TASK_FIELDS.filter((field) => field !== 'title'),
];

const SAMPLE_LENGTH = 60;

interface ColumnItem extends vscode.QuickPickItem {
  /** Column to read the field from; undefined = do not import the field. */
  column: number | undefined;
}

interface ReviewItem extends vscode.QuickPickItem {
  /** The field to change, or undefined for the Import action. */
  field?: TaskField;
}

function columnName(row: HeaderRow, index: number): string {
  return row.headers[index] || `Column ${columnLetter(index)}`;
}

function sampleText(value: string): string {
  const text = value.replace(/\s+/g, ' ');
  return text.length > SAMPLE_LENGTH ? `${text.slice(0, SAMPLE_LENGTH - 1)}…` : text;
}

/**
 * The columns the user can pick for `field`. Columns with neither a header nor a
 * sample value are left out, and so is the title's column for every other field,
 * so the title can never be taken away.
 */
function columnItems(row: HeaderRow, mapping: ColumnMapping, field: TaskField): ColumnItem[] {
  const items: ColumnItem[] = [];
  if (field !== 'title') {
    items.push({ column: undefined, label: 'Not imported' });
  }

  row.headers.forEach((header, index) => {
    const sample = row.sample[index] ?? '';
    if ((!header && !sample) || (field !== 'title' && index === mapping.title)) {
      return;
    }
    const usedFor = TASK_FIELDS.find((other) => other !== field && mapping[other] === index);
    const notes = [
      `Column ${columnLetter(index)}`,
      mapping[field] === index ? 'current' : undefined,
      usedFor ? `now ${FIELD_LABELS[usedFor]}` : undefined,
    ];
    items.push({
      column: index,
      label: columnName(row, index),
      description: notes.filter(Boolean).join(' · '),
      detail: sample ? `e.g. ${sampleText(sample)}` : undefined,
    });
  });
  return items;
}

function reviewItems(row: HeaderRow, mapping: ColumnMapping): ReviewItem[] {
  return [
    { label: '$(check) Import with these columns', alwaysShow: true },
    { label: 'Columns', kind: vscode.QuickPickItemKind.Separator },
    ...REVIEW_ORDER.map((field) => {
      const index = mapping[field];
      return {
        field,
        label: field === 'title' ? `${FIELD_LABELS[field]} (required)` : FIELD_LABELS[field],
        description:
          index === undefined
            ? 'Not imported'
            : `${columnName(row, index)} (column ${columnLetter(index)})`,
      };
    }),
  ];
}

/** One line for the log, e.g. 'Title ← "Work item" (B), Notes ← "Remarks" (E)'. */
export function describeMapping(row: HeaderRow, mapping: ColumnMapping): string {
  return REVIEW_ORDER.flatMap((field) => {
    const index = mapping[field];
    return index === undefined
      ? []
      : [`${FIELD_LABELS[field]} ← "${columnName(row, index)}" (${columnLetter(index)})`];
  }).join(', ');
}

/**
 * Lets the user map columns by hand when no title column was detected: first
 * the title column, then a review list where any field can be changed before
 * importing. Columns that were detected are filled in already.
 *
 * Resolves to the mapping, or undefined if the user cancels.
 */
export async function pickColumnMapping(
  row: HeaderRow,
  source: string,
  pick: PickOne = showQuickPick,
): Promise<ColumnMapping | undefined> {
  const title = `Map columns: ${source}`;
  const pickColumn = (mapping: ColumnMapping, field: TaskField, placeHolder: string) =>
    pick(columnItems(row, mapping, field), {
      title,
      placeHolder,
      matchOnDescription: true,
      matchOnDetail: true,
    });

  const titleColumn = await pickColumn(
    row.detected,
    'title',
    'No title column was found. Which column holds the task title?',
  );
  if (titleColumn?.column === undefined) {
    return undefined;
  }
  let mapping = assignColumn(row.detected, 'title', titleColumn.column);

  for (;;) {
    const choice = await pick(reviewItems(row, mapping), {
      title,
      placeHolder: 'Check the columns, then choose Import. Pick a field to change its column.',
    });
    if (!choice) {
      return undefined;
    }
    if (!choice.field) {
      return mapping;
    }

    const field = choice.field;
    const column = await pickColumn(
      mapping,
      field,
      `Which column should ${FIELD_LABELS[field]} come from?`,
    );
    // Escape here goes back to the review list without changing anything.
    if (column) {
      mapping = assignColumn(mapping, field, column.column);
    }
  }
}
