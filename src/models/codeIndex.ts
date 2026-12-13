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
 * This outline goes to the LLM; code goes too only if `taskMapper.llm.codeSharing` allows.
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

/** Where a file's symbols came from: our grammars, a VS Code language extension, or nowhere (path only). */
export type SymbolSource = 'tree-sitter' | 'vscode' | 'none';

/** One file in the index (spec: Appendix A, `IndexedFile`). */
export interface IndexedFile {
  /** Forward slashes, relative to its workspace folder; prefixed with the folder name in a multi-root workspace. */
  path: string;
  /** e.g. `typescript`, `python`, or VS Code's language ID such as `go`. */
  language: string;
  sizeBytes: number;
  /** SHA-256 of the file's bytes, hex. A file is read again only when this changes. */
  contentHash: string;
  /** Number of lines, so line ranges from the AI can be checked. Missing in hand-made entries. */
  lineCount?: number;
  /** `none` means the file is kept by path only. */
  source: SymbolSource;
  symbols: CodeSymbol[];
  /** The latest commits that touched the file, newest first, when git context is on. */
  recentCommits?: RecentCommit[];
}

/** The map of the codebase the mapper works from (spec: Appendix A, `CodeIndex`). */
export interface CodeIndex {
  /** Goes up by one whenever the indexed files change, so a mapping can tell it is out of date. */
  version: number;
  /** When this index was built, ISO 8601. */
  builtAt: string;
  /** False if indexing was cancelled: some files may be missing or out of date. */
  complete: boolean;
  /** Every indexed file, in the order the walk found them. */
  files: IndexedFile[];
  /** How many files and folders were left out, by reason, e.g. `{ gitignore: 6 }`. */
  skipped: Record<string, number>;
}
