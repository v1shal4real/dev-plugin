import { parseCsv } from './csvParser';
import { decodeText } from './decode';
import { TaskImportError } from './errors';
import type { ColumnMapping, ParseResult } from './types';

/** File extensions the importer accepts (lower-case, without the dot). */
export const SUPPORTED_EXTENSIONS = ['csv'] as const;

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? '' : fileName.slice(dot + 1).toLowerCase();
}

/** Parses a task file of any supported type, choosing the reader from its extension. */
export function parseTaskFile(
  fileName: string,
  bytes: Uint8Array,
  options: { columns?: ColumnMapping } = {},
): ParseResult {
  switch (extensionOf(fileName)) {
    case 'csv':
      return parseCsv(decodeText(bytes), options);
    default:
      throw new TaskImportError(
        'UNSUPPORTED_FILE',
        `${fileName} is not a supported task file. Use: ${SUPPORTED_EXTENSIONS.map((e) => `.${e}`).join(', ')}.`,
      );
  }
}
