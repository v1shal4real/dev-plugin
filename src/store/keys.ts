/** Storage keys shared by the board and task stores. */
export const BOARDS_KEY = 'taskMapper.boards';
export const ACTIVE_BOARD_KEY = 'taskMapper.activeBoard';

/** Each board's task mappings are stored under their own key, by task ID. */
export function mappingsKey(boardId: string): string {
  return `taskMapper.mappings.${boardId}`;
}

/** Each board's tasks are stored under their own key. */
export function tasksKey(boardId: string): string {
  return `taskMapper.tasks.${boardId}`;
}
