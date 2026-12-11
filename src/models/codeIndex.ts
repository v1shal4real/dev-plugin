/** What kind of thing a symbol is (spec: Appendix A, `CodeSymbol`). */
export const SYMBOL_KINDS = [
  'function',
  'class',
  'method',
  'interface',
  'type',
  'variable',
  'config_key',
] as const;

export type SymbolKind = (typeof SYMBOL_KINDS)[number];

/**
 * A named piece of code in a file: a function, class, method, type and so on.
 * Only this outline goes to the LLM, never the code itself.
 */
export interface CodeSymbol {
  /** For a class member, `ClassName.member`. */
  name: string;
  kind: SymbolKind;
  /** True if other files can import it. A class member counts when its class is exported and the member is public. */
  exported: boolean;
  /** 1-based, inclusive. */
  startLine: number;
  /** 1-based, inclusive. */
  endLine: number;
  /** The declaration on one line without its body, e.g. `function add(a: number, b: number): number`. Shortened if long. */
  signature?: string;
}

/** A commit that touched a file (spec: Appendix A, `IndexedFile.recentCommits`). */
export interface RecentCommit {
  /** The first line of the commit message. */
  message: string;
  /** When it was committed, ISO 8601. */
  date: string;
}
