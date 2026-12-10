/** A named set of tasks, e.g. one sprint. Created by a leader (spec: Appendix A). */
export interface WorkBoard {
  /** UUID. */
  id: string;
  /** e.g. "Sprint 12". */
  name: string;
  /** Who created the board (their OS user name). */
  createdBy: string;
  /** ISO 8601. */
  createdAt: string;
  /** Tasks on the board, in import order. */
  taskIds: string[];
}

export const MAX_BOARD_NAME_LENGTH = 80;

/** Checks the shape of a board read back from storage. */
export function isWorkBoard(value: unknown): value is WorkBoard {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const board = value as Record<string, unknown>;
  return (
    typeof board.id === 'string' &&
    typeof board.name === 'string' &&
    typeof board.createdBy === 'string' &&
    typeof board.createdAt === 'string' &&
    Array.isArray(board.taskIds) &&
    board.taskIds.every((id) => typeof id === 'string')
  );
}
