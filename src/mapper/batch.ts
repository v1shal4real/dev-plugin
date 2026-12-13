/**
 * Batch mapping (spec: UC3 steps 2–7). Groups tasks into batches, and for each
 * one: shortlists files, builds the prompt, sends it, checks the reply against
 * the index, sends one re-check if something fixable failed, and decides each
 * task's status. Batches run one after another and each result is handed over
 * as soon as it is ready, so one failed batch never loses the others.
 *
 * Failures:
 * - Rate limits, overloads, server and network errors are retried with
 *   growing waits (up to `maxRetries`), then the batch's tasks fail.
 * - A reply that can't be read gets one repair request, then the tasks fail.
 * - A request that is too large, or a reply cut off, splits the batch in two.
 * - Tasks the reply skipped are sent once more on their own, then fail.
 * - No service, no key, a refused key or a cancel stops the whole run: the
 *   tasks not reached keep their status.
 *
 * Nothing here touches VS Code; the command (`commands/mapTasks.ts`) supplies
 * the AI client, the code reader and the storage.
 */
import { LlmError } from '../ai/llmProvider';
import type { LlmPrompt, SendOptions } from '../ai/llmClient';
import type { LlmResponse } from '../ai/llmProvider';
import type { CodeIndex, TaskMapping } from '../models';
import { buildMappingPrompt } from './prompt';
import type { BatchItem, MappingPromptOptions, PromptTask } from './prompt';
import { applyRecheck, buildRecheckPrompt, describeRecheck, recheckItems } from './recheck';
import { Shortlister } from './shortlist';
import { MappingResponseError, describeValidation, parseMappingResponse } from './validate';
import type { ValidationResult } from './validate';

/** The two requests batch mapping sends. `LlmClient` has both. */
export interface MappingClient {
  sendMappingRequest(prompt: LlmPrompt, options?: SendOptions): Promise<LlmResponse>;
  sendRecheckRequest(prompt: LlmPrompt, options?: SendOptions): Promise<LlmResponse>;
}

export interface BatchMappingOptions {
  /** Tasks per request (spec: 8). */
  batchSize?: number;
  /** Retries of one request after a rate limit or network error (spec: 3). */
  maxRetries?: number;
  /** First wait before a retry; each later one doubles, up to `maxDelayMs`. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** A best target below this confidence sends the task to Needs review (spec: 0.5). */
  reviewBelow?: number;
  /** Passed on to the prompt builder. Code goes in through `readCode`, not here. */
  prompt?: Omit<MappingPromptOptions, 'sources'>;
}

export const DEFAULT_BATCH_MAPPING: Required<Omit<BatchMappingOptions, 'prompt'>> = {
  batchSize: 8,
  maxRetries: 3,
  baseDelayMs: 2_000,
  maxDelayMs: 30_000,
  reviewBelow: 0.5,
};

/** Longest wait honoured when the service says how long to wait. */
const MAX_RETRY_AFTER_MS = 60_000;

export interface MapTasksInput extends BatchMappingOptions {
  tasks: readonly PromptTask[];
  index: CodeIndex;
  client: MappingClient;
  /**
   * Reads the code of these files for the request, if the user allowed code
   * sharing. Leave out to send the outline only.
   */
  readCode?: (paths: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  signal?: AbortSignal;
  /** Called before each batch is sent, with its tasks. */
  onBatchStart?: (taskIds: readonly string[], batch: number) => void | Promise<void>;
  /** Called with each batch's results as soon as they are ready. */
  onBatchDone?: (result: BatchResult) => void | Promise<void>;
  /** For tests: waits before a retry. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => Date;
}

export type TaskOutcomeStatus = 'mapped' | 'needs_review' | 'failed';

/** What happened to one task. */
export interface TaskOutcome {
  taskId: string;
  status: TaskOutcomeStatus;
  /** Present unless the task failed. */
  mapping?: TaskMapping;
  /** Why it needs review, or why it failed; empty when mapped. */
  reasons: string[];
}

export interface BatchResult {
  /** 1-based, in the order the batches were sent. */
  batch: number;
  outcomes: TaskOutcome[];
  /** Lines for the Output panel. */
  log: string[];
  /** Files whose code was in the request. */
  codePaths: string[];
  /** Requests sent for this batch, re-check and retries included. */
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export interface MapTasksResult {
  outcomes: TaskOutcome[];
  batches: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** Set when the run stopped early (cancel, no service, no key, key refused). */
  stoppedBy?: LlmError;
}

/** Errors that stop the whole run: the next batch would fail the same way. */
const STOPS_RUN: ReadonlySet<LlmError['kind']> = new Set([
  'not_configured',
  'no_api_key',
  'auth',
  'cancelled',
]);

/** Errors that a smaller batch may avoid. */
const SPLITS_BATCH: ReadonlySet<LlmError['kind']> = new Set(['bad_request', 'truncated']);

/** Why a task needs review, in plain words; empty when it can be trusted as it is. */
export function reviewReasons(mapping: TaskMapping, reviewBelow = 0.5): string[] {
  const reasons: string[] = [];
  const scores = [...mapping.targets, ...mapping.newCode].map((t) => t.confidence);
  if (scores.length === 0) {
    reasons.push('no matching code found');
  } else {
    const best = Math.max(...scores);
    if (best < reviewBelow) {
      reasons.push(`best match is only ${Math.round(best * 100)}% sure`);
    }
  }
  const corrected =
    mapping.targets.filter((t) => t.correction).length +
    mapping.newCode.filter((n) => n.correction).length +
    mapping.newCode.flatMap((n) => n.usedIn).filter((u) => u.correction).length;
  if (corrected > 0) {
    reasons.push(
      `${corrected} ${corrected === 1 ? 'place was' : 'places were'} corrected by the AI`,
    );
  }
  if (mapping.clarificationQuestion) {
    reasons.push(`the AI asked: ${mapping.clarificationQuestion}`);
  }
  return reasons;
}

/** Splits tasks into batches of at most `size`, in order. */
export function splitIntoBatches<T>(items: readonly T[], size: number): T[][] {
  const step = Math.max(1, Math.floor(size));
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += step) {
    batches.push(items.slice(i, i + step));
  }
  return batches;
}

/**
 * Rough size of a run before anything is sent, from outline-only prompts:
 * the number of requests and the input tokens. Used to ask before mapping
 * many tasks (spec: above 50).
 */
export function estimateMapping(
  tasks: readonly PromptTask[],
  index: CodeIndex,
  options: BatchMappingOptions = {},
): { requests: number; inputTokens: number } {
  const settings = { ...DEFAULT_BATCH_MAPPING, ...options };
  const shortlister = new Shortlister(index.files);
  let inputTokens = 0;
  const batches = splitIntoBatches(tasks, settings.batchSize);
  for (const batch of batches) {
    const items = batch.map((task) => ({ task, candidates: shortlister.shortlist(task) }));
    inputTokens += buildMappingPrompt(items, options.prompt).estimatedTokens;
  }
  return { requests: batches.length, inputTokens };
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
  });

interface QueuedBatch {
  tasks: PromptTask[];
  /** True for tasks a reply skipped, sent once more. They fail if skipped again. */
  second: boolean;
}

/** Maps tasks to code in batches. Resolves with every task's outcome; never rejects on AI errors. */
export async function mapTasksInBatches(input: MapTasksInput): Promise<MapTasksResult> {
  const settings = { ...DEFAULT_BATCH_MAPPING, ...dropUndefined(input) };
  const sleep = input.sleep ?? defaultSleep;
  const shortlister = new Shortlister(input.index.files);
  const queue: QueuedBatch[] = splitIntoBatches(input.tasks, settings.batchSize).map((tasks) => ({
    tasks,
    second: false,
  }));
  const run: MapTasksResult = {
    outcomes: [],
    batches: 0,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
  };

  while (queue.length > 0) {
    if (input.signal?.aborted) {
      run.stoppedBy = new LlmError('cancelled', 'Mapping was cancelled.');
      break;
    }
    const queued = queue.shift() as QueuedBatch;
    const number = run.batches + 1;
    const result: BatchResult = {
      batch: number,
      outcomes: [],
      log: [],
      codePaths: [],
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
    const send = async (kind: 'mapping' | 'recheck', prompt: LlmPrompt) => {
      result.requests++;
      const response =
        kind === 'mapping'
          ? await input.client.sendMappingRequest(prompt, { signal: input.signal, retries: 0 })
          : await input.client.sendRecheckRequest(prompt, { signal: input.signal, retries: 0 });
      result.inputTokens += response.usage.inputTokens;
      result.outputTokens += response.usage.outputTokens;
      return response;
    };

    const items: BatchItem[] = queued.tasks.map((task) => ({
      task,
      candidates: shortlister.shortlist(task),
    }));
    const paths = [...new Set(items.flatMap((item) => item.candidates.map((c) => c.file.path)))];
    const sources = input.readCode && paths.length > 0 ? await input.readCode(paths) : undefined;
    const prompt = buildMappingPrompt(items, { ...input.prompt, sources });
    if (!prompt.fits && queued.tasks.length > 1) {
      queue.unshift(...halves(queued));
      continue;
    }
    run.batches = number;
    result.codePaths = prompt.codePaths;
    if (prompt.trimmed.length > 0) {
      result.log.push(`Batch ${number}: left out ${prompt.trimmed.join(', ')} to fit the request.`);
    }
    await input.onBatchStart?.(prompt.taskIds, number);

    let checked: ValidationResult | undefined;
    let failure: string | undefined;
    try {
      checked = await requestMapping(prompt, send, settings, sleep, input, result);
    } catch (error) {
      const llmError = asLlmError(error);
      if (STOPS_RUN.has(llmError.kind) || input.signal?.aborted) {
        run.stoppedBy =
          llmError.kind === 'cancelled' || input.signal?.aborted
            ? new LlmError('cancelled', 'Mapping was cancelled.')
            : llmError;
        addTotals(run, result);
        // The tasks of this batch were not mapped: hand back nothing for them.
        await input.onBatchDone?.(result);
        break;
      }
      if (SPLITS_BATCH.has(llmError.kind) && queued.tasks.length > 1) {
        result.log.push(`Batch ${number}: ${llmError.message} Trying again in smaller batches.`);
        addTotals(run, result);
        await input.onBatchDone?.(result);
        queue.unshift(...halves(queued));
        continue;
      }
      failure = llmError.message;
    }

    if (checked) {
      result.log.push(`Batch ${number}: ${describeValidation(checked)}`);
      checked = await recheck(checked, send, input, result, number);
      for (const mapping of checked.mappings) {
        const reasons = reviewReasons(mapping, settings.reviewBelow);
        result.outcomes.push({
          taskId: mapping.taskId,
          status: reasons.length > 0 ? 'needs_review' : 'mapped',
          mapping,
          reasons,
        });
      }
      const skipped = queued.tasks.filter((t) => checked?.missingTaskIds.includes(t.id));
      if (skipped.length > 0 && !queued.second) {
        queue.push({ tasks: skipped, second: true });
      } else {
        for (const task of skipped) {
          result.outcomes.push({
            taskId: task.id,
            status: 'failed',
            reasons: ['the AI did not answer for this task'],
          });
        }
      }
    } else {
      result.log.push(`Batch ${number} failed: ${failure}`);
      for (const task of queued.tasks) {
        result.outcomes.push({ taskId: task.id, status: 'failed', reasons: [failure ?? 'failed'] });
      }
    }

    run.outcomes.push(...result.outcomes);
    addTotals(run, result);
    await input.onBatchDone?.(result);
  }
  return run;
}

/** Sends the mapping request, retrying on passing errors and once on an unreadable reply. */
async function requestMapping(
  prompt: ReturnType<typeof buildMappingPrompt>,
  send: (kind: 'mapping', prompt: LlmPrompt) => Promise<LlmResponse>,
  settings: typeof DEFAULT_BATCH_MAPPING,
  sleep: NonNullable<MapTasksInput['sleep']>,
  input: MapTasksInput,
  result: BatchResult,
): Promise<ValidationResult> {
  let retries = 0;
  let repaired = false;
  let request: LlmPrompt = prompt;
  for (;;) {
    try {
      const response = await send('mapping', request);
      return parseMappingResponse(response.text, {
        taskIds: prompt.taskIds,
        index: input.index,
        maxTargets: input.prompt?.maxTargets,
        now: input.now,
      });
    } catch (error) {
      if (error instanceof MappingResponseError) {
        if (repaired) {
          throw new LlmError(
            'bad_request',
            `${error.message} It could not be read after a second try.`,
          );
        }
        repaired = true;
        result.log.push(`Batch ${result.batch}: ${error.message} Asking again for valid JSON.`);
        request = {
          system: prompt.system,
          prompt: `${prompt.prompt}\nYour last reply could not be read: ${error.message} Reply again with JSON only, following the schema exactly.\n`,
        };
        continue;
      }
      const llmError = asLlmError(error);
      if (!llmError.retryable || retries >= settings.maxRetries || input.signal?.aborted) {
        throw llmError;
      }
      retries++;
      const wait = Math.min(
        llmError.retryAfterMs ?? settings.baseDelayMs * 2 ** (retries - 1),
        llmError.retryAfterMs !== undefined ? MAX_RETRY_AFTER_MS : settings.maxDelayMs,
      );
      result.log.push(
        `Batch ${result.batch}: ${llmError.message} Retry ${retries} of ${settings.maxRetries} in ${Math.round(wait / 1000)} s.`,
      );
      await sleep(wait, input.signal);
    }
  }
}

/** Sends one re-check if anything fixable failed. Any problem with it keeps the first result. */
async function recheck(
  checked: ValidationResult,
  send: (kind: 'recheck', prompt: LlmPrompt) => Promise<LlmResponse>,
  input: MapTasksInput,
  result: BatchResult,
  number: number,
): Promise<ValidationResult> {
  const items = recheckItems(checked);
  if (items.length === 0) {
    return checked;
  }
  try {
    const response = await send('recheck', buildRecheckPrompt(items, { index: input.index }));
    const rechecked = applyRecheck(checked, items, response.text, {
      taskIds: checked.mappings.map((m) => m.taskId),
      index: input.index,
      maxTargets: input.prompt?.maxTargets,
      now: input.now,
    });
    result.log.push(`Batch ${number}: ${describeRecheck(rechecked.recheck)}`);
    return rechecked;
  } catch (error) {
    if (error instanceof LlmError && STOPS_RUN.has(error.kind)) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    result.log.push(`Batch ${number}: re-check skipped (${message}); keeping the first answer.`);
    return checked;
  }
}

function halves(batch: QueuedBatch): QueuedBatch[] {
  const middle = Math.ceil(batch.tasks.length / 2);
  return [
    { tasks: batch.tasks.slice(0, middle), second: batch.second },
    { tasks: batch.tasks.slice(middle), second: batch.second },
  ];
}

function addTotals(run: MapTasksResult, batch: BatchResult): void {
  run.requests += batch.requests;
  run.inputTokens += batch.inputTokens;
  run.outputTokens += batch.outputTokens;
}

function asLlmError(error: unknown): LlmError {
  return error instanceof LlmError
    ? error
    : new LlmError('network', `The request failed: ${String(error)}`, { cause: error });
}

function dropUndefined(input: BatchMappingOptions): BatchMappingOptions {
  return Object.fromEntries(
    Object.entries({
      batchSize: input.batchSize,
      maxRetries: input.maxRetries,
      baseDelayMs: input.baseDelayMs,
      maxDelayMs: input.maxDelayMs,
      reviewBelow: input.reviewBelow,
    }).filter(([, v]) => v !== undefined),
  );
}

/** One line for the end of a run, e.g. "Mapped 6, Needs review 2, Failed 0 (2 requests, …)." */
export function describeMappingRun(result: MapTasksResult): string {
  const count = (status: TaskOutcomeStatus) =>
    result.outcomes.filter((o) => o.status === status).length;
  const tokens = (n: number) => n.toLocaleString('en-US');
  let line =
    `Mapped ${count('mapped')}, Needs review ${count('needs_review')}, Failed ${count('failed')}` +
    ` (${result.requests} ${result.requests === 1 ? 'request' : 'requests'}, ` +
    `${tokens(result.inputTokens)} tokens sent, ${tokens(result.outputTokens)} received).`;
  if (result.stoppedBy) {
    line += ` Stopped early: ${result.stoppedBy.message}`;
  }
  return line;
}
