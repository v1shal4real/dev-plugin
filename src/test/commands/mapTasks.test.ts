import * as assert from 'assert';
import * as vscode from 'vscode';
import { ApiKeyStore, CodeSharingConsent, LlmClient, LlmError } from '../../ai';
import type { LlmProvider, LlmRequest, LlmResponse } from '../../ai';
import { mapTasks } from '../../commands/mapTasks';
import type { MapTasksServices, MapTasksUi } from '../../commands/mapTasks';
import { CONFIG_SECTION, SETTING_KEYS } from '../../constants';
import type { IndexCache, SymbolExtractor } from '../../indexer';
import type { CodeIndex } from '../../models';
import { BoardStore, MappingStore, TaskStore } from '../../store';
import { useTestLogger } from '../helpers/logger';
import { MemorySecretStorage } from '../helpers/memorySecrets';
import { MemoryStorage } from '../helpers/memoryStorage';

const INDEX: CodeIndex = {
  version: 2,
  builtAt: '2026-12-13T00:00:00Z',
  complete: true,
  skipped: {},
  files: [
    {
      path: 'src/auth/login.ts',
      language: 'typescript',
      sizeBytes: 100,
      contentHash: 'a',
      lineCount: 200,
      source: 'tree-sitter',
      symbols: [
        { name: 'handleLogin', kind: 'function', exported: true, startLine: 12, endLine: 40 },
      ],
    },
  ],
};

type Answer = (request: LlmRequest) => string | LlmError;

/** Answers each mapping request: confident for "login" tasks, unsure for the rest. */
const byTitle: Answer = (request) => {
  const tasks = [...request.prompt.matchAll(/## Task "([^"]+)"\nTitle: (.*)/g)];
  return JSON.stringify({
    results: tasks.map(([, id, title]) => ({
      taskId: id,
      targets: [
        {
          path: 'src/auth/login.ts',
          symbol: 'handleLogin',
          startLine: null,
          endLine: null,
          confidence: title.includes('login') ? 0.9 : 0.3,
          reason: 'Login code',
        },
      ],
      newCode: [],
      brief: 'Change login.',
      suggestedSubtasks: [],
      clarificationQuestion: null,
    })),
  });
};

class ScriptedProvider implements LlmProvider {
  readonly id = 'anthropic' as const;
  readonly model = 'claude-haiku-5-5';
  readonly requests: LlmRequest[] = [];
  constructor(private readonly answers: Answer[]) {}

  complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(request);
    const answer = (this.answers.length > 1 ? this.answers.shift() : this.answers[0]) as Answer;
    const text = answer(request);
    return text instanceof LlmError
      ? Promise.reject(text)
      : Promise.resolve({ text, model: this.model, usage: { inputTokens: 50, outputTokens: 5 } });
  }
}

async function setup(answers: Answer[] = [byTitle]) {
  const storage = new MemoryStorage();
  const boards = new BoardStore(storage);
  const tasks = new TaskStore(storage, boards);
  const board = await boards.create('Sprint 1', 'lead');
  await boards.setActive(board.id);
  await tasks.importTasks(board.id, [
    { sourceId: 'T-1', title: 'Fix login lockout', sourceRow: 2 },
    { sourceId: 'T-2', title: 'Improve performance', sourceRow: 3 },
    { sourceId: 'T-3', title: 'Fix login timeout', sourceRow: 4 },
  ]);
  const keys = new ApiKeyStore(new MemorySecretStorage());
  await keys.set('anthropic', 'test-key');
  const provider = new ScriptedProvider(answers);
  const llm = new LlmClient(keys, {
    readSettings: () => ({ provider: 'anthropic', model: provider.model }),
    createProvider: () => provider,
  });
  const services: MapTasksServices = {
    boards,
    tasks,
    mappings: new MappingStore(storage),
    symbols: {} as SymbolExtractor,
    indexCache: {
      load: () => Promise.resolve(INDEX),
      exclusive: (work: () => Promise<unknown>) => work(),
    } as unknown as IndexCache,
    apiKeys: keys,
    llm,
    codeSharing: new CodeSharingConsent(storage),
  };
  const asked = { codeSharing: 0, retry: [] as string[], confirm: [] as string[] };
  const ui: Partial<MapTasksUi> = {
    confirm: (message) => {
      asked.confirm.push(message);
      return Promise.resolve(true);
    },
    askCodeSharing: () => {
      asked.codeSharing++;
      return Promise.resolve('no');
    },
    offerRetry: (message) => {
      asked.retry.push(message);
      return Promise.resolve(false);
    },
  };
  return { services, board, provider, asked, ui };
}

function setLlm(provider?: string, model?: string): Thenable<void[]> {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  return Promise.all([
    config.update(SETTING_KEYS.llmProvider, provider, vscode.ConfigurationTarget.Global),
    config.update(SETTING_KEYS.llmModel, model, vscode.ConfigurationTarget.Global),
  ]);
}

suite('Map Tasks to Code', () => {
  useTestLogger();
  suiteSetup(() => setLlm('anthropic', 'claude-haiku-5-5'));
  suiteTeardown(() => setLlm(undefined, undefined));

  test('maps unmapped tasks, saves the mappings and sets Mapped or Needs review', async () => {
    const { services, board, provider, asked, ui } = await setup();
    const result = await mapTasks(services, undefined, { ui });

    assert.strictEqual(provider.requests.length, 1, 'three tasks fit in one batch of 8');
    assert.strictEqual(asked.codeSharing, 1, 'asked once per run');
    assert.ok(!provider.requests[0].prompt.includes('Code:'), 'outline only after "no"');
    assert.strictEqual(result?.outcomes.length, 3);
    const tasks = services.tasks.list(board.id);
    assert.deepStrictEqual(
      tasks.map((t) => [t.id, t.status, t.mappingNote]),
      [
        ['T-1', 'mapped', undefined],
        ['T-2', 'needs_review', 'Best match is only 30% sure'],
        ['T-3', 'mapped', undefined],
      ],
    );
    const saved = services.mappings.get(board.id, 'T-1');
    assert.strictEqual(saved?.targets[0].symbol, 'handleLogin');
    assert.deepStrictEqual(saved?.targets[0].chunks, [
      { startLine: 12, endLine: 40, symbolName: 'handleLogin' },
    ]);
    assert.strictEqual(saved?.indexVersion, 2);
  });

  test('a sidebar task maps just that task; tasks further along keep their status', async () => {
    const { services, board, provider, ui } = await setup();
    await services.tasks.update(board.id, 'T-3', { status: 'in_development' });
    const task = services.tasks.get(board.id, 'T-3');
    assert.ok(task);

    await mapTasks(services, { kind: 'task', task }, { ui });

    assert.strictEqual(provider.requests.length, 1);
    assert.ok(provider.requests[0].prompt.includes('## Task "T-3"'));
    assert.ok(!provider.requests[0].prompt.includes('## Task "T-1"'));
    assert.strictEqual(services.tasks.get(board.id, 'T-3')?.status, 'in_development');
    assert.ok(services.mappings.get(board.id, 'T-3'));
    assert.strictEqual(services.tasks.get(board.id, 'T-1')?.status, 'not_mapped');
  });

  test('a failed batch marks its tasks Failed, keeps other batches, and offers Retry', async () => {
    const down = () => new LlmError('server', 'The service had an error.');
    const { services, board, asked, ui } = await setup([down, down, down, down, byTitle]);
    await vscode.workspace
      .getConfiguration(CONFIG_SECTION)
      .update(SETTING_KEYS.mappingBatchSize, 2, vscode.ConfigurationTarget.Global);
    try {
      await mapTasks(services, undefined, { ui, sleep: () => Promise.resolve() });
    } finally {
      await vscode.workspace
        .getConfiguration(CONFIG_SECTION)
        .update(SETTING_KEYS.mappingBatchSize, undefined, vscode.ConfigurationTarget.Global);
    }

    assert.deepStrictEqual(
      services.tasks.list(board.id).map((t) => [t.id, t.status]),
      [
        ['T-1', 'failed'],
        ['T-2', 'failed'],
        ['T-3', 'mapped'],
      ],
    );
    assert.strictEqual(
      services.tasks.get(board.id, 'T-1')?.mappingNote,
      'The service had an error.',
    );
    assert.strictEqual(asked.retry.length, 1);
    assert.ok(asked.retry[0].includes('Failed 2'));
  });

  test('a refused key stops the run and puts unfinished tasks back', async () => {
    const { services, board, ui } = await setup([() => new LlmError('auth', 'Key refused.')]);
    const result = await mapTasks(services, undefined, { ui });

    assert.strictEqual(result?.stoppedBy?.kind, 'auth');
    assert.deepStrictEqual(
      services.tasks.list(board.id).map((t) => t.status),
      ['not_mapped', 'not_mapped', 'not_mapped'],
    );
  });

  test('when everything is mapped, asks before mapping it all again', async () => {
    const { services, board, provider, asked, ui } = await setup();
    await mapTasks(services, undefined, { ui });
    await services.tasks.update(board.id, 'T-2', { status: 'mapped' });

    await mapTasks(services, undefined, {
      ui: { ...ui, confirm: (m) => (asked.confirm.push(m), Promise.resolve(false)) },
    });
    assert.deepStrictEqual(asked.confirm, [
      'All 3 tasks on "Sprint 1" are already mapped. Map them all again?',
    ]);
    assert.strictEqual(provider.requests.length, 1, 'nothing sent after "no"');
  });

  test('Retry maps the given task ids', async () => {
    const { services, board, provider, ui } = await setup();
    await mapTasks(services, ['T-2'], { ui });
    assert.strictEqual(provider.requests.length, 1);
    assert.strictEqual(services.tasks.get(board.id, 'T-2')?.status, 'needs_review');
    assert.strictEqual(services.tasks.get(board.id, 'T-1')?.status, 'not_mapped');
  });
});
