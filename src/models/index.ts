/**
 * Models
 *
 * Shared data types: Task, CodeIndex, Target, TaskMapping, status and progress. No runtime logic or vscode imports.
 */
export { DEFAULT_ROLE, ROLES, isRole } from './role';
export type { Role } from './role';
export { MAX_BOARD_NAME_LENGTH, isWorkBoard } from './workBoard';
export type { WorkBoard } from './workBoard';
export {
  INITIAL_TASK_STATUS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TRANSITIONS,
  TRANSITION_IDS,
  isTask,
  isTaskStatus,
  isTransitionId,
  transitionsFrom,
} from './task';
export type { StatusTransition, Task, TaskChanges, TaskStatus, TransitionId } from './task';
export { SYMBOL_KINDS } from './codeIndex';
export type {
  CodeIndex,
  CodeSymbol,
  IndexedFile,
  RecentCommit,
  SymbolKind,
  SymbolSource,
} from './codeIndex';
export type { Chunk, Correction, NewCode, Target, TaskMapping, UsePlace } from './mapping';
