/**
 * IDs shared between package.json `contributes` and the code.
 * If you rename one here, rename it in package.json too.
 */
export const VIEW_CONTAINER_ID = 'taskMapper';

export const VIEW_IDS = {
  tasks: 'taskMapper.tasks',
} as const;

export const COMMAND_IDS = {
  importTasks: 'taskMapper.importTasks',
  createBoard: 'taskMapper.createBoard',
  switchBoard: 'taskMapper.switchBoard',
  openTask: 'taskMapper.openTask',
  startWork: 'taskMapper.startWork',
  submitForReview: 'taskMapper.submitForReview',
  approve: 'taskMapper.approve',
  requestChanges: 'taskMapper.requestChanges',
  mapTasks: 'taskMapper.mapTasks',
  reindex: 'taskMapper.reindex',
  openTarget: 'taskMapper.openTarget',
  nextChunk: 'taskMapper.nextChunk',
  previousChunk: 'taskMapper.previousChunk',
  stopChunkNavigation: 'taskMapper.stopChunkNavigation',
  viewSuggestion: 'taskMapper.viewSuggestion',
  chooseAiService: 'taskMapper.chooseAiService',
  setApiKey: 'taskMapper.setApiKey',
  clearApiKey: 'taskMapper.clearApiKey',
  checkAiConnection: 'taskMapper.checkAiConnection',
} as const;

export type CommandId = (typeof COMMAND_IDS)[keyof typeof COMMAND_IDS];

/** Settings live under `taskMapper.*` in VS Code settings. */
export const CONFIG_SECTION = 'taskMapper';

export const SETTING_KEYS = {
  role: 'role',
  indexMaxFiles: 'index.maxFiles',
  indexMaxFileSizeKB: 'index.maxFileSizeKB',
  indexExclude: 'index.exclude',
  indexGitContext: 'index.gitContext',
  llmProvider: 'llm.provider',
  llmModel: 'llm.model',
  llmBaseUrl: 'llm.baseUrl',
  llmCodeSharing: 'llm.codeSharing',
  mappingBatchSize: 'mapping.batchSize',
  editorShowMappedLines: 'editor.showMappedLines',
} as const;
