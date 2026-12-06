/**
 * IDs shared between package.json `contributes` and the code.
 * If you rename one here, rename it in package.json too.
 */
export const VIEW_CONTAINER_ID = 'taskMapper';

export const VIEW_IDS = {
  tasks: 'taskMapper.tasks',
} as const;

export const COMMAND_IDS = {
  createBoard: 'taskMapper.createBoard',
} as const;

export type CommandId = (typeof COMMAND_IDS)[keyof typeof COMMAND_IDS];

/** Settings live under `taskMapper.*` in VS Code settings. */
export const CONFIG_SECTION = 'taskMapper';

export const SETTING_KEYS = {
  role: 'role',
} as const;
