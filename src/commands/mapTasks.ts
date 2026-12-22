import * as vscode from 'vscode';
import { LlmError, askInVsCode, decideCodeSharing, describeCodeSharing, serviceLabel } from '../ai';
import type { AskCodeSharing, CodeSharingDecision } from '../ai';
import { COMMAND_IDS } from '../constants';
import { getLogger } from '../logger';
import {
  Shortlister,
  describeMappingRun,
  estimateMapping,
  isPrivateFile,
  mapTasksInBatches,
  readSources,
} from '../mapper';
import type { MapTasksResult, TaskOutcome } from '../mapper';
import type { CodeIndex, Task, TaskStatus } from '../models';
import {
  getCodeSharingMode,
  getLlmSettings,
  getMappingBatchSize,
  resolveLlmSettings,
} from '../settings';
import type { CommandServices } from './index';
import { reindex } from './reindex';

/** What mapping needs from the shared services: everything but the views. */
export type MapTasksServices = Omit<CommandServices, 'taskModal' | 'chunkNavigator'>;

/** Above this many tasks, the user is asked before anything is sent (spec: UC3). */
export const CONFIRM_ABOVE = 50;

/**
 * Statuses that mapping sets. A task further along (To Do, In Development, …)
 * gets its new mapping but keeps its status.
 */
const MAPPING_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'not_mapped',
  'mapping',
  'mapped',
  'needs_review',
  'failed',
  'stale',
]);

/** Statuses picked when no task is named: never mapped, failed or out of date. */
const NEEDS_MAPPING: ReadonlySet<TaskStatus> = new Set(['not_mapped', 'failed', 'stale']);

/** What the command may be called with: a task from the sidebar, or task IDs (Retry). */
type MapTarget = { kind: 'task'; task: Task } | readonly string[] | undefined;

/** Questions the command asks, replaceable in tests. */
export interface MapTasksUi {
  /** "Map these again?" and the "many tasks" check. Resolves to true to go on. */
  confirm(message: string, detail: string, button: string): Promise<boolean>;
  askCodeSharing: AskCodeSharing;
  /** Shown after a run with failed tasks; resolves to true to retry them. */
  offerRetry(message: string): Promise<boolean>;
}

const VSCODE_UI: MapTasksUi = {
  confirm: async (message, detail, button) =>
    (await vscode.window.showInformationMessage(message, { modal: true, detail }, button)) ===
    button,
  askCodeSharing: askInVsCode,
  offerRetry: async (message) =>
    (await vscode.window.showWarningMessage(message, 'Retry')) === 'Retry',
};

export interface MapTasksCommandOptions {
  ui?: Partial<MapTasksUi>;
  /** For tests: waits before a retry. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Maps tasks to the code they will change (spec: UC3). With a task from the
 * sidebar, maps that task; with task IDs, those; otherwise every task on the
 * active board that was never mapped, failed or went stale. Results are saved
 * batch by batch, so a failure or cancel keeps what was already done.
 */
export function mapTasks(
  services: MapTasksServices,
  target?: MapTarget,
  options: MapTasksCommandOptions = {},
): Promise<MapTasksResult | undefined> {
  // Holds off the file watcher until the run is saved, so code edited meanwhile is
  // followed from the index this run mapped against (spec: UC5).
  return services.indexCache.exclusive(() => runMapTasks(services, target, options));
}

async function runMapTasks(
  services: MapTasksServices,
  target: MapTarget | undefined,
  options: MapTasksCommandOptions,
): Promise<MapTasksResult | undefined> {
  const ui = { ...VSCODE_UI, ...options.ui };
  const log = getLogger();
  const board = services.boards.active();
  if (!board) {
    void vscode.window.showWarningMessage('Import tasks first: there is no work board yet.');
    return undefined;
  }

  const all = services.tasks.list(board.id);
  let tasks: Task[];
  if (target && !Array.isArray(target) && 'kind' in target) {
    tasks = all.filter((t) => t.id === target.task.id);
  } else if (Array.isArray(target)) {
    const ids = new Set(target);
    tasks = all.filter((t) => ids.has(t.id));
  } else {
    tasks = all.filter((t) => NEEDS_MAPPING.has(t.status));
    if (tasks.length === 0 && all.length > 0) {
      const again = await ui.confirm(
        `All ${all.length} tasks on "${board.name}" are already mapped. Map them all again?`,
        'Their current mappings are replaced.',
        'Map Again',
      );
      tasks = again ? all : [];
    }
  }
  if (tasks.length === 0) {
    if (all.length === 0) {
      void vscode.window.showInformationMessage('There are no tasks on this board to map.');
    }
    return undefined;
  }

  const index = await loadIndex(services);
  if (!index) {
    return undefined;
  }

  // Sets up the AI service and key first, if they are missing.
  try {
    await services.llm.getProvider();
  } catch (error) {
    showStop(error);
    return undefined;
  }
  const settings = resolveLlmSettings(getLlmSettings());
  if (!settings) {
    return undefined;
  }

  const batchSize = getMappingBatchSize();
  if (tasks.length > CONFIRM_ABOVE) {
    const estimate = estimateMapping(tasks, index, { batchSize });
    const go = await ui.confirm(
      `Map ${tasks.length} tasks with ${serviceLabel(settings)}?`,
      `This sends ${estimate.requests} requests, about ${estimate.inputTokens.toLocaleString('en-US')} tokens of task text and file outlines (more if code is shared), plus the AI's answers.`,
      'Map',
    );
    if (!go) {
      return undefined;
    }
  }

  // Asked once per run, about every file that might be sent.
  const shortlister = new Shortlister(index.files);
  const files = [
    ...new Set(tasks.flatMap((task) => shortlister.shortlist(task).map((c) => c.file.path))),
  ]
    .filter((path) => !isPrivateFile(path))
    .sort();
  const sharing: CodeSharingDecision = await decideCodeSharing({
    mode: getCodeSharingMode(),
    target: settings,
    consent: services.codeSharing,
    files,
    purpose: `to map ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} to code`,
    ask: ui.askCodeSharing,
  });

  const before = new Map(tasks.map((t) => [t.id, t.status]));
  const sentCode = new Set<string>();
  const started = Date.now();
  log.info(
    `Mapping ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} on "${board.name}" with ${serviceLabel(settings)} (${settings.model}), ${batchSize} per request.`,
  );

  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Task Mapper: Mapping tasks',
      cancellable: true,
    },
    async (progress, token) => {
      const abort = new AbortController();
      const listener = token.onCancellationRequested(() => abort.abort());
      let done = 0;
      try {
        return await mapTasksInBatches({
          tasks,
          index,
          client: services.llm,
          batchSize,
          readCode: sharing.allowed ? (paths) => readSources(paths) : undefined,
          signal: abort.signal,
          sleep: options.sleep,
          onBatchStart: async (taskIds, batch) => {
            progress.report({ message: `batch ${batch}, ${done} of ${tasks.length} done` });
            for (const id of taskIds) {
              if (MAPPING_STATUSES.has(before.get(id) ?? 'to_do')) {
                await services.tasks.update(board.id, id, { status: 'mapping' });
              }
            }
          },
          onBatchDone: async (batch) => {
            batch.log.forEach((line) => log.info(line));
            batch.codePaths.forEach((path) => sentCode.add(path));
            await services.mappings.save(
              board.id,
              batch.outcomes.flatMap((o) => (o.mapping ? [o.mapping] : [])),
            );
            for (const outcome of batch.outcomes) {
              await saveOutcome(services, board.id, outcome, before.get(outcome.taskId));
            }
            done += batch.outcomes.length;
            progress.report({
              message: `${done} of ${tasks.length} done`,
              increment: (batch.outcomes.length / tasks.length) * 100,
            });
          },
        });
      } finally {
        listener.dispose();
      }
    },
  );

  // Tasks a stopped run never answered go back to where they were.
  for (const task of services.tasks.list(board.id)) {
    const previous = before.get(task.id);
    if (task.status === 'mapping' && previous) {
      await services.tasks.update(board.id, task.id, { status: previous });
    }
  }

  log.info(describeCodeSharing(sharing, settings, [...sentCode].sort()));
  const summary = describeMappingRun(result);
  log.info(`${summary} (${Date.now() - started} ms)`);

  const failed = result.outcomes.filter((o) => o.status === 'failed').map((o) => o.taskId);
  if (result.stoppedBy && result.stoppedBy.kind !== 'cancelled') {
    showStop(result.stoppedBy);
  } else if (failed.length > 0) {
    void ui
      .offerRetry(`Task Mapper: ${summary} See the Task Mapper output for details.`)
      .then((retry) =>
        retry ? vscode.commands.executeCommand(COMMAND_IDS.mapTasks, failed) : undefined,
      );
  } else if (!result.stoppedBy) {
    void vscode.window.showInformationMessage(`Task Mapper: ${summary}`);
  }
  return result;
}

/** The saved index, or a fresh one if there is none yet (spec: built first if missing). */
async function loadIndex(services: MapTasksServices): Promise<CodeIndex | undefined> {
  const saved = await services.indexCache.load();
  if (saved && saved.files.length > 0) {
    return saved;
  }
  getLogger().info('No code index yet: indexing the workspace before mapping.');
  const built = await reindex(services.symbols, services.indexCache);
  if (!built || built.index.files.length === 0) {
    if (built) {
      void vscode.window.showWarningMessage('Nothing to map against: no code files were indexed.');
    }
    return undefined;
  }
  return built.index;
}

/** Sets a task's status and note from its outcome. */
async function saveOutcome(
  services: MapTasksServices,
  boardId: string,
  outcome: TaskOutcome,
  previous: TaskStatus | undefined,
): Promise<void> {
  if (!services.tasks.get(boardId, outcome.taskId)) {
    return;
  }
  const note = outcome.reasons.length > 0 ? capitalise(outcome.reasons.join('; ')) : undefined;
  const status: TaskStatus | undefined =
    previous && MAPPING_STATUSES.has(previous) ? outcome.status : previous;
  await services.tasks.update(boardId, outcome.taskId, {
    ...(status ? { status } : {}),
    mappingNote: note,
  });
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Explains why mapping could not start or had to stop, with the command that fixes it. */
function showStop(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  getLogger().warn(`Mapping stopped: ${message}`);
  if (!(error instanceof LlmError) || error.kind === 'cancelled') {
    if (!(error instanceof LlmError)) {
      void vscode.window.showErrorMessage(`Task Mapper: ${message}`);
    }
    return;
  }
  const fix =
    error.kind === 'not_configured'
      ? (['Choose AI Service', COMMAND_IDS.chooseAiService] as const)
      : error.kind === 'no_api_key' || error.kind === 'auth'
        ? (['Set API Key', COMMAND_IDS.setApiKey] as const)
        : undefined;
  void vscode.window
    .showErrorMessage(`Task Mapper: ${message}`, ...(fix ? [fix[0]] : []))
    .then((picked) =>
      fix && picked === fix[0] ? vscode.commands.executeCommand(fix[1]) : undefined,
    );
}
