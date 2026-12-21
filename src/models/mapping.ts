/** A run of lines in a file, 1-based and inclusive (spec: Appendix A, `Chunk`). */
export interface Chunk {
  startLine: number;
  endLine: number;
  /** The symbol the lines belong to, when there is one. */
  symbolName?: string;
}

/**
 * Set on anything the AI got wrong at first and fixed when asked again, so the
 * developer can see what happened between the AI and the code.
 */
export interface Correction {
  /** What the AI first said, e.g. "symbol rateLimit in src/auth/login.ts". */
  said: string;
  /** Why that failed the check, e.g. "no such symbol in the file". */
  problem: string;
  /** The AI's reason for adding it, given when asked again. */
  why: string;
}

/** One place in existing code a task will change (spec: Appendix A, `Target`). */
export interface Target {
  path: string;
  symbol?: string;
  /** One or more line ranges, in file order. Empty means the whole file. */
  chunks: Chunk[];
  /** From 0 to 1. */
  confidence: number;
  reason: string;
  /** Kept when the task is mapped again (UC5). */
  pinned?: boolean;
  /** Present when the AI fixed this target on re-check. */
  correction?: Correction;
  /**
   * Set by drift detection when the place can't be found any more, e.g.
   * "handleLogin is no longer in src/auth/login.ts". The chunks keep the
   * lines it last had. Cleared if it turns up again.
   */
  missing?: string;
}

/** A place that will use a new function or file. */
export interface UsePlace {
  path: string;
  symbol?: string;
  /** The line there, when the AI could tell; otherwise the symbol's first line, if any. */
  line?: number;
  /** The line of code that would use it, e.g. `if (!(await checkRateLimit(ip))) return;`. */
  call?: string;
  /** One line on the change there. */
  note: string;
  /** Present when the AI fixed this place on re-check. */
  correction?: Correction;
}

/** A function or file the task needs that does not exist yet. */
export interface NewCode {
  kind: 'function' | 'file';
  /** For a function, the existing file it goes in. For a file, the new file's path. */
  path: string;
  name: string;
  signature?: string;
  purpose: string;
  /** For a function: the symbol it comes right after, if any. */
  afterSymbol?: string;
  /**
   * For a function: the 1-based line it starts at, from the AI when it saw the
   * code, otherwise worked out from `afterSymbol` or the end of the file.
   */
  line?: number;
  usedIn: UsePlace[];
  /** From 0 to 1. */
  confidence: number;
  /** Present when the AI fixed this, or turned a wrong target into it, on re-check. */
  correction?: Correction;
}

/** What mapping found for one task (spec: Appendix A, `TaskMapping`). */
export interface TaskMapping {
  taskId: string;
  /** Highest confidence first. */
  targets: Target[];
  /** New functions and files the task needs; highest confidence first. */
  newCode: NewCode[];
  brief: string;
  suggestedSubtasks?: string[];
  clarificationQuestion?: string;
  /** ISO 8601. */
  mappedAt: string;
  /** The `CodeIndex.version` the mapping was checked against, so a stale one can be spotted. */
  indexVersion: number;
}
