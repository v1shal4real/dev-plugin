/** Storage keys shared by the board and task stores. */
export const BOARDS_KEY = 'taskMapper.boards';
export const ACTIVE_BOARD_KEY = 'taskMapper.activeBoard';

/** Each board's tasks are stored under their own key. */
export function tasksKey(boardId: string): string {
  return `taskMapper.tasks.${boardId}`;
}
