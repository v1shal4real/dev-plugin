import * as assert from 'assert';
import { LlmError } from '../../ai';
import type { LlmPrompt, LlmResponse } from '../../ai';
import {
  describeMappingRun,
  estimateMapping,
  mapTasksInBatches,
  reviewReasons,
  splitIntoBatches,
} from '../../mapper';
import type { BatchResult, MappingClient, PromptTask } from '../../mapper';
import type { CodeIndex, CodeSymbol, IndexedFile, TaskMapping } from '../../models';

function symbol(name: string, startLine: number, endLine: number): CodeSymbol {
  return { name, kind: 'function', exported: true, startLine, endLine };
}

function file(path: string, lineCount: number, symbols: CodeSymbol[] = []): IndexedFile {
  return {
    path,
    language: 'typescript',
    sizeBytes: 100,
    contentHash: path,
    lineCount,
    source: 'tree-sitter',
    symbols,
  };
}

const INDEX: CodeIndex = {
  version: 4,
  builtAt: '2026-12-13T00:00:00Z',
  complete: true,
  skipped: {},
  files: [
    file('src/auth/login.ts', 200, [symbol('handleLogin', 12, 40)]),
    file('src/auth/signup.ts', 80, [symbol('createAccount', 20, 60)]),
    file('src/billing/invoice.ts', 90, [symbol('createInvoice', 5, 50)]),
  ],
};

const task = (id: string, title = 'Fix login rate limit'): PromptTask => ({ id, title });

type Reply = string | LlmError | ((prompt: LlmPrompt) => string | LlmError);

/** A fake AI: answers mapping and re-check requests from scripted replies, in order. */
class FakeClient implements MappingClient {
  readonly mapping: LlmPrompt[] = [];
  readonly recheck: LlmPrompt[] = [];
  constructor(
    private readonly mappingReplies: Reply[],
    private readonly recheckReplies: Reply[] = [],
  ) {}

  sendMappingRequest(prompt: LlmPrompt): Promise<LlmResponse> {
    this.mapping.push(prompt);
    return this.answer(this.mappingReplies.shift(), prompt);
  }

  sendRecheckRequest(prompt: LlmPrompt): Promise<LlmResponse> {
    this.recheck.push(prompt);
    return this.answer(this.recheckReplies.shift(), prompt);
  }

  private answer(reply: Reply | undefined, prompt: LlmPrompt): Promise<LlmResponse> {
    const value = typeof reply === 'function' ? reply(prompt) : reply;
    if (value === undefined) {
      return Promise.reject(new Error('no reply scripted'));
    }
    if (value instanceof LlmError) {
      return Promise.reject(value);
    }
    return Promise.resolve({
      text: value,
      model: 'fake',
      usage: { inputTokens: 100, outputTokens: 10 },
    });
  }
}

function result(taskId: string, extra: Record<string, unknown> = {}) {
  return {
    taskId,
    targets: [
      {
        path: 'src/auth/login.ts',
        symbol: 'handleLogin',
        startLine: null,
        endLine: null,
        confidence: 0.9,
        reason: 'Login lives here',
      },
    ],
    newCode: [],
    brief: 'Change the login handler.',
    suggestedSubtasks: [],
    clarificationQuestion: null,
    ...extra,
  };
}

const reply = (...results: unknown[]) => JSON.stringify({ results });

/** Answers every task id in the prompt with a good result. */
const answerAll = (prompt: LlmPrompt) => {
  const ids = [...prompt.prompt.matchAll(/Task "([^"]+)"/g)].map((m) => m[1]);
  return reply(...ids.map((id) => result(id)));
};

const noWait = () => Promise.resolve();

suite('Batch mapping', () => {
  test('splits tasks into batches of the chosen size, keeping order', () => {
    assert.deepStrictEqual(splitIntoBatches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.deepStrictEqual(splitIntoBatches([1, 2], 0), [[1], [2]]);
  });

  test('maps every batch and hands each one over as soon as it is done', async () => {
    const tasks = ['T-1', 'T-2', 'T-3'].map((id) => task(id));
    const client = new FakeClient([answerAll, answerAll]);
    const seen: BatchResult[] = [];
    const run = await mapTasksInBatches({
      tasks,
      index: INDEX,
      client,
      batchSize: 2,
      onBatchDone: (batch) => {
        seen.push(batch);
      },
    });
    assert.strictEqual(client.mapping.length, 2);
    assert.deepStrictEqual(
      seen.map((b) => b.outcomes.map((o) => [o.taskId, o.status])),
      [
        [
          ['T-1', 'mapped'],
          ['T-2', 'mapped'],
        ],
        [['T-3', 'mapped']],
      ],
    );
    assert.strictEqual(run.outcomes[0].mapping?.indexVersion, 4);
    assert.deepStrictEqual([run.requests, run.inputTokens, run.outputTokens], [2, 200, 20]);
    assert.strictEqual(
      describeMappingRun(run),
      'Mapped 3, Needs review 0, Failed 0 (2 requests, 200 tokens sent, 20 received).',
    );
  });

  test('retries a rate limit with growing waits, honouring the wait the service asks for', async () => {
    const waits: number[] = [];
    const client = new FakeClient([
      new LlmError('rate_limit', 'Rate limited.'),
      new LlmError('overloaded', 'Busy.', { retryAfterMs: 7_000 }),
      new LlmError('network', 'Dropped.'),
      answerAll,
    ]);
    const run = await mapTasksInBatches({
      tasks: [task('T-1')],
      index: INDEX,
      client,
      baseDelayMs: 1_000,
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    assert.deepStrictEqual(waits, [1_000, 7_000, 4_000]);
    assert.strictEqual(run.outcomes[0].status, 'mapped');
  });

  test('after three retries the batch fails, and the next batch still runs', async () => {
    const busy = new LlmError('server', 'The service had an error.');
    const client = new FakeClient([busy, busy, busy, busy, answerAll]);
    const run = await mapTasksInBatches({
      tasks: [task('T-1'), task('T-2')],
      index: INDEX,
      client,
      batchSize: 1,
      sleep: noWait,
    });
    assert.deepStrictEqual(
      run.outcomes.map((o) => [o.taskId, o.status, o.reasons]),
      [
        ['T-1', 'failed', ['The service had an error.']],
        ['T-2', 'mapped', []],
      ],
    );
  });

  test('an unreadable reply gets one repair request, then the tasks fail', async () => {
    const fixed = await mapTasksInBatches({
      tasks: [task('T-1')],
      index: INDEX,
      client: new FakeClient(['Sure! Here you go.', answerAll]),
    });
    assert.strictEqual(fixed.outcomes[0].status, 'mapped');

    const client = new FakeClient(['nope', 'still nope']);
    const failed = await mapTasksInBatches({ tasks: [task('T-1')], index: INDEX, client });
    assert.strictEqual(client.mapping.length, 2);
    assert.ok(client.mapping[1].prompt.includes('Your last reply could not be read'));
    assert.strictEqual(failed.outcomes[0].status, 'failed');
  });

  test('a request that is too large, or a cut-off reply, splits the batch in two', async () => {
    const client = new FakeClient([
      new LlmError('bad_request', 'The request is too long for the model.'),
      answerAll,
      new LlmError('truncated', 'The reply was cut off.'),
      answerAll,
      answerAll,
    ]);
    const run = await mapTasksInBatches({
      tasks: ['T-1', 'T-2', 'T-3', 'T-4'].map((id) => task(id)),
      index: INDEX,
      client,
      batchSize: 4,
    });
    assert.deepStrictEqual(
      run.outcomes.map((o) => [o.taskId, o.status]),
      [
        ['T-1', 'mapped'],
        ['T-2', 'mapped'],
        ['T-3', 'mapped'],
        ['T-4', 'mapped'],
      ],
    );
    assert.strictEqual(client.mapping.length, 5);
  });

  test('a skipped task is sent once more on its own, then fails', async () => {
    const client = new FakeClient([reply(result('T-1')), reply()]);
    const run = await mapTasksInBatches({
      tasks: [task('T-1'), task('T-2')],
      index: INDEX,
      client,
    });
    assert.strictEqual(client.mapping.length, 2);
    assert.deepStrictEqual(
      run.outcomes.map((o) => [o.taskId, o.status, o.reasons]),
      [
        ['T-1', 'mapped', []],
        ['T-2', 'failed', ['the AI did not answer for this task']],
      ],
    );
  });

  test('a refused key or a cancel stops the run; tasks not reached get no outcome', async () => {
    const run = await mapTasksInBatches({
      tasks: [task('T-1'), task('T-2')],
      index: INDEX,
      client: new FakeClient([answerAll, new LlmError('auth', 'The API key was refused.')]),
      batchSize: 1,
    });
    assert.deepStrictEqual(
      run.outcomes.map((o) => o.taskId),
      ['T-1'],
    );
    assert.strictEqual(run.stoppedBy?.kind, 'auth');
    assert.ok(describeMappingRun(run).endsWith('Stopped early: The API key was refused.'));

    const abort = new AbortController();
    abort.abort();
    const cancelled = await mapTasksInBatches({
      tasks: [task('T-1')],
      index: INDEX,
      client: new FakeClient([]),
      signal: abort.signal,
    });
    assert.deepStrictEqual(cancelled.outcomes, []);
    assert.strictEqual(cancelled.stoppedBy?.kind, 'cancelled');
  });

  test('fixable mistakes get one re-check, and corrected tasks need review', async () => {
    const wrong = result('T-1', {
      targets: [
        {
          path: 'src/auth/login.ts',
          symbol: 'rateLimit',
          startLine: null,
          endLine: null,
          confidence: 0.9,
          reason: 'Limit logins',
        },
      ],
    });
    const client = new FakeClient(
      [reply(wrong)],
      [
        JSON.stringify({
          answers: [
            {
              id: 'R1',
              decision: 'fix',
              why: 'Meant the login handler',
              fix: {
                path: 'src/auth/login.ts',
                symbol: 'handleLogin',
                startLine: null,
                endLine: null,
              },
            },
          ],
        }),
      ],
    );
    const batches: BatchResult[] = [];
    const run = await mapTasksInBatches({
      tasks: [task('T-1')],
      index: INDEX,
      client,
      onBatchDone: (b) => {
        batches.push(b);
      },
    });
    assert.strictEqual(client.recheck.length, 1);
    const [outcome] = run.outcomes;
    assert.strictEqual(outcome.status, 'needs_review');
    assert.deepStrictEqual(outcome.reasons, ['1 place was corrected by the AI']);
    assert.strictEqual(outcome.mapping?.targets[0].symbol, 'handleLogin');
    assert.ok(batches[0].log.some((line) => line.includes('Re-check: 1 fixed.')));
  });

  test('a failed re-check keeps the first answer', async () => {
    const wrong = result('T-1', {
      targets: [
        {
          path: 'src/auth/login.ts',
          symbol: 'nope',
          startLine: null,
          endLine: null,
          confidence: 0.9,
          reason: 'x',
        },
        {
          path: 'src/auth/signup.ts',
          symbol: null,
          startLine: null,
          endLine: null,
          confidence: 0.8,
          reason: 'y',
        },
      ],
    });
    const run = await mapTasksInBatches({
      tasks: [task('T-1')],
      index: INDEX,
      client: new FakeClient([reply(wrong)], [new LlmError('server', 'Down.')]),
    });
    assert.strictEqual(run.outcomes[0].status, 'mapped');
    assert.deepStrictEqual(
      run.outcomes[0].mapping?.targets.map((t) => t.path),
      ['src/auth/signup.ts'],
    );
  });

  test('code goes in only through readCode', async () => {
    const client = new FakeClient([answerAll]);
    const asked: string[][] = [];
    const run: BatchResult[] = [];
    await mapTasksInBatches({
      tasks: [task('T-1')],
      index: INDEX,
      client,
      readCode: (paths) => {
        asked.push([...paths]);
        return Promise.resolve(
          new Map([['src/auth/login.ts', 'export function handleLogin() {}\n']]),
        );
      },
      onBatchDone: (b) => {
        run.push(b);
      },
    });
    assert.ok(asked[0].includes('src/auth/login.ts'));
    assert.deepStrictEqual(run[0].codePaths, ['src/auth/login.ts']);
    assert.ok(client.mapping[0].prompt.includes('export function handleLogin'));
  });

  test('says why a task needs review', () => {
    const mapping: TaskMapping = {
      taskId: 'T-1',
      targets: [{ path: 'a.ts', chunks: [], confidence: 0.42, reason: 'r' }],
      newCode: [],
      brief: '',
      clarificationQuestion: 'Which login page?',
      mappedAt: '',
      indexVersion: 1,
    };
    assert.deepStrictEqual(reviewReasons(mapping), [
      'best match is only 42% sure',
      'the AI asked: Which login page?',
    ]);
    assert.deepStrictEqual(
      reviewReasons({ ...mapping, targets: [], clarificationQuestion: undefined }),
      ['no matching code found'],
    );
    assert.deepStrictEqual(
      reviewReasons({
        ...mapping,
        clarificationQuestion: undefined,
        targets: [{ ...mapping.targets[0], confidence: 0.5 }],
      }),
      [],
    );
  });

  test('estimates requests and tokens before sending anything', () => {
    const estimate = estimateMapping(
      Array.from({ length: 9 }, (_, i) => task(`T-${i}`)),
      INDEX,
      { batchSize: 4 },
    );
    assert.strictEqual(estimate.requests, 3);
    assert.ok(estimate.inputTokens > 0);
  });
});
