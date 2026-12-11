import type { Node } from 'web-tree-sitter';
import type { CodeSymbol } from '../models';

/** Signatures longer than this are cut and end with "…". */
export const MAX_SIGNATURE_LENGTH = 160;

/** Collapses whitespace to single spaces and shortens to `MAX_SIGNATURE_LENGTH`. */
export function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_SIGNATURE_LENGTH
    ? `${line.slice(0, MAX_SIGNATURE_LENGTH - 1).trimEnd()}…`
    : line;
}

/**
 * The text of `node` from its first non-decorator token up to (not including) `stop`,
 * or to its end. Used to show a declaration without its body or value.
 */
export function head(node: Node, stop?: Node | null): string {
  const start = node.children.find((child) => child.type !== 'decorator') ?? node;
  const end = stop ? stop.startIndex : node.endIndex;
  return node.text.slice(start.startIndex - node.startIndex, end - node.startIndex);
}

/**
 * Overloads (`function f(a: string): void; function f(a: any) {}` in TypeScript,
 * `@overload` or a property getter and setter in Python) are several functions in a
 * row with one name. Keep one symbol spanning all of them, with the first signature,
 * so the index has one `f`.
 */
export function mergeOverloads(symbols: CodeSymbol[]): CodeSymbol[] {
  const merged: CodeSymbol[] = [];
  for (const symbol of symbols) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      previous.name === symbol.name &&
      previous.kind === symbol.kind &&
      (symbol.kind === 'function' || symbol.kind === 'method')
    ) {
      previous.endLine = symbol.endLine;
      previous.exported ||= symbol.exported;
    } else {
      merged.push(symbol);
    }
  }
  return merged;
}
