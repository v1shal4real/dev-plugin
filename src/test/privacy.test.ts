/**
 * Privacy (DEV-27): nothing reaches the AI service beyond what
 * `taskMapper.llm.codeSharing` allows.
 *
 * These tests run the real Map Tasks to Code command against real files on
 * disk, with a fake AI service that records every request that would leave
 * the computer: mapping requests, retries, the "reply with valid JSON" request
 * and the re-check. Each file holds a unique marker string in its code (never
 * in its declaration line, which the outline may send), so a marker in a
 * request means that file's code was sent.
 */
import * as assert from 'assert';
import * as vscode from 'vscode';
import {
  ApiKeyStore,
  CodeSharingConsent,
  LlmClient,
  LlmError,
  RECHECK_RESPONSE_SCHEMA,
  apiKeyId,
} from '../ai';
import type { CodeSharingAnswer, LlmProvider, LlmRequest, LlmResponse } from '../ai';
import type { MapTasksServices } from '../commands/mapTasks';
import { mapTasks } from '../commands/mapTasks';
import { CONFIG_SECTION, SETTING_KEYS } from '../constants';
import type { IndexCache, SymbolExtractor } from '../indexer';
import { Shortlister } from '../mapper';
import type { CodeIndex, CodeSymbol, IndexedFile } from '../models';
import { BoardStore, MappingStore, TaskStore } from '../store';
import { useTestLogger } from './helpers/logger';
import { MemorySecretStorage } from './helpers/memorySecrets';
import { MemoryStorage } from './helpers/memoryStorage';

const FIXTURE = 'privacy-fixture';

/** A marker per file. Finding one in a request means that file's code was sent. */
const MARKERS = {
  login: 'PRIVATE-LOGIN-7Q2',
  billing: 'PRIVATE-BILLING-9X4',
  env: 'PRIVATE-ENV-3K8',
  credentials: 'PRIVATE-CREDENTIALS-5M1',
} as const;

const FILES: Record<keyof typeof MARKERS, { path: string; text: string; symbols: CodeSymbol[] }> = {
  login: {
    path: `${FIXTURE}/src/auth/login.ts`,
    text: [
      'export function handleLogin(user: string, password: string): boolean {',
      `  const audit = '${MARKERS.login}';`,
      '  return checkPassword(user, password, audit);',
      '}',
      '',
      'export function checkPassword(user: string, password: string, audit: string): boolean {',
      '  return user.length > 0 && password.length > 0 && audit.length > 0;',
      '}',
      '',
    ].join('\n'),
    symbols: [
      fn(
        'handleLogin',
        1,
        4,
        'export function handleLogin(user: string, password: string): boolean',
      ),
      fn(
        'checkPassword',
        6,
        8,
        'export function checkPassword(user: string, password: string, audit: string): boolean',
      ),
    ],
  },
  billing: {
    path: `${FIXTURE}/src/billing/invoice.ts`,
    text: [
      'export function createInvoice(amount: number): string {',
      `  return '${MARKERS.billing}' + amount;`,
      '}',
      '',
    ].join('\n'),
    symbols: [fn('createInvoice', 1, 3, 'export function createInvoice(amount: number): string')],
  },
  env: {
    path: `${FIXTURE}/.env`,
    text: `LOGIN_SECRET=${MARKERS.env}\n`,
    symbols: [{ name: 'LOGIN_SECRET', kind: 'variable', exported: true, startLine: 1, endLine: 1 }],
  },
  credentials: {
    path: `${FIXTURE}/config/credentials.json`,
    text: `{ "loginPassword": "${MARKERS.credentials}" }\n`,
    symbols: [
      { name: 'loginPassword', kind: 'config_key', exported: true, startLine: 1, endLine: 1 },
    ],
  },
};

function fn(name: string, startLine: number, endLine: number, signature: string): CodeSymbol {
  return { name, kind: 'function', exported: true, startLine, endLine, signature };
}

/**
 * The index the tests map against. It lists the secret files too: the indexer
 * never would, but an older index, another tool or a mistake might, and they
 * must still never be sent.
 */
const INDEX: CodeIndex = {
  version: 1,
  builtAt: '2026-12-13T00:00:00Z',
  complete: true,
  skipped: {},
  files: Object.values(FILES).map((f): IndexedFile => ({
    path: f.path,
    language: 'typescript',
    sizeBytes: f.text.length,
    contentHash: f.path,
    lineCount: f.text.split('\n').length - 1,
    source: 'tree-sitter',
    symbols: f.symbols,
  })),
};

const TASKS = [
  { sourceId: 'T-1', title: 'Fix login lockout after failed password attempts', sourceRow: 2 },
  { sourceId: 'T-2', title: 'Show a login error when the password is wrong', sourceRow: 3 },
];

const reply = (...results: unknown[]) => JSON.stringify({ results });

const result = (taskId: string, symbol: string) => ({
  taskId,
  targets: [
    {
      path: FILES.login.path,
      symbol,
      startLine: null,
      endLine: null,
      confidence: 0.9,
      reason: 'Login code',
    },
  ],
  newCode: [],
  brief: 'Change the login check.',
  suggestedSubtasks: [],
  clarificationQuestion: null,
});

/**
 * A fake AI service that records every request. For mapping it first fails
 * with a rate limit (so a retry is sent), then answers with something that
 * isn't JSON (so the repair request is sent), then answers with a made-up
 * function (so the re-check is sent). Later runs get a good answer straight away.
 */
class RecordingService implements LlmProvider {
  readonly requests: LlmRequest[] = [];
  private readonly script: (string | LlmError)[] = [
    new LlmError('rate_limit', 'Rate limited.'),
    'Sure, here is the mapping you asked for.',
    reply(result('T-1', 'lockAccount'), result('T-2', 'handleLogin')),
  ];

  constructor(
    readonly id: LlmProvider['id'],
    readonly model: string,
  ) {}

  complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(request);
    let text: string | LlmError;
    if (!request.schema) {
      text = 'OK';
    } else if (request.schema === RECHECK_RESPONSE_SCHEMA) {
      text = JSON.stringify({
        answers: [
          {
            id: 'R1',
            decision: 'fix',
            why: 'Meant the password check',
            fix: {
              path: FILES.login.path,
              symbol: 'checkPassword',
              startLine: null,
              endLine: null,
            },
          },
        ],
      });
    } else {
      text =
        this.script.shift() ?? reply(result('T-1', 'checkPassword'), result('T-2', 'handleLogin'));
    }
    return text instanceof LlmError
      ? Promise.reject(text)
      : Promise.resolve({ text, model: this.model, usage: { inputTokens: 10, outputTokens: 1 } });
  }
}

/** The requests one run sent. The AI client reuses a service between runs, so each run is cut out. */
class Sent {
  constructor(readonly requests: readonly LlmRequest[]) {}

  /** Everything sent, as one string. */
  text(): string {
    return this.requests.map((r) => `${r.system}\n${r.prompt}`).join('\n');
  }

  kinds(): string[] {
    return this.requests.map((r) => (r.schema === RECHECK_RESPONSE_SCHEMA ? 'recheck' : 'mapping'));
  }
}

const config = () => vscode.workspace.getConfiguration(CONFIG_SECTION);

async function setService(
  provider: 'anthropic' | 'openai-compatible',
  model: string,
  baseUrl?: string,
): Promise<void> {
  const target = vscode.ConfigurationTarget.Global;
  await config().update(SETTING_KEYS.llmProvider, provider, target);
  await config().update(SETTING_KEYS.llmModel, model, target);
  await config().update(SETTING_KEYS.llmBaseUrl, baseUrl, target);
}

function setSharing(
  mode: string | undefined,
  target = vscode.ConfigurationTarget.Global,
): Thenable<void> {
  return config().update(SETTING_KEYS.llmCodeSharing, mode, target);
}

/** One workspace's stores, a key for each remote service, and a run function. */
async function newWorkspace() {
  const storage = new MemoryStorage();
  const boards = new BoardStore(storage);
  const tasks = new TaskStore(storage, boards);
  const board = await boards.create('Privacy', 'lead');
  await boards.setActive(board.id);
  await tasks.importTasks(board.id, TASKS);

  const keys = new ApiKeyStore(new MemorySecretStorage());
  await keys.set('anthropic', 'test-key');
  await keys.set(
    apiKeyId({ provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' }),
    'test-key',
  );
  const services: RecordingService[] = [];
  const llm = new LlmClient(keys, {
    createProvider: (settings) => {
      const service = new RecordingService(settings.provider, settings.model);
      services.push(service);
      return service;
    },
  });
  const commandServices: MapTasksServices = {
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

  const questions: string[][] = [];
  /** Runs Map Tasks to Code on every task, answering the code-sharing question with `answer`. */
  const run = async (answer?: CodeSharingAnswer) => {
    for (const task of tasks.list(board.id)) {
      await tasks.update(board.id, task.id, { status: 'not_mapped' });
    }
    const before = new Map(services.map((s) => [s, s.requests.length]));
    const result = await mapTasks(commandServices, undefined, {
      ui: {
        confirm: () => Promise.resolve(true),
        askCodeSharing: (question) => {
          questions.push([...question.files]);
          return Promise.resolve(answer);
        },
        offerRetry: () => Promise.resolve(false),
      },
      sleep: () => Promise.resolve(),
    });
    assert.ok(result, 'the run started');
    const service = services[services.length - 1];
    return new Sent(service.requests.slice(before.get(service) ?? 0));
  };
  return { run, questions, services, llm, board, mappings: commandServices.mappings };
}

function assertNoCode(sent: Sent): void {
  const text = sent.text();
  for (const [file, marker] of Object.entries(MARKERS)) {
    assert.ok(!text.includes(marker), `code from the ${file} file was sent`);
  }
  assert.ok(!text.includes('\nCode:\n'), 'a code block was sent');
}

/** Only the shortlisted, non-secret file's code was sent, in every mapping request. */
function assertOnlyAllowedCode(sent: Sent): void {
  const text = sent.text();
  assert.ok(!text.includes(MARKERS.billing), 'code from a file not on the shortlist was sent');
  assert.ok(!text.includes(MARKERS.env), '.env contents were sent');
  assert.ok(!text.includes(MARKERS.credentials), 'credentials.json contents were sent');
  for (const request of sent.requests) {
    if (request.schema === RECHECK_RESPONSE_SCHEMA) {
      assert.ok(!request.prompt.includes(MARKERS.login), 'the re-check sent code');
    } else {
      assert.ok(
        request.prompt.includes(MARKERS.login),
        'a mapping request lacked the allowed code',
      );
    }
  }
}

suite('Privacy: nothing is sent beyond what code sharing allows', () => {
  useTestLogger();
  const root = () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, 'the test workspace is open');
    return folder.uri;
  };
  let hadVscodeFolder = true;

  suiteSetup(async () => {
    for (const file of Object.values(FILES)) {
      const uri = vscode.Uri.joinPath(root(), ...file.path.split('/'));
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(file.text));
    }
    try {
      await vscode.workspace.fs.stat(vscode.Uri.joinPath(root(), '.vscode'));
    } catch {
      hadVscodeFolder = false;
    }
  });

  setup(() => setService('anthropic', 'claude-haiku-5-5'));

  teardown(async () => {
    await setSharing(undefined);
    await setSharing(undefined, vscode.ConfigurationTarget.Workspace);
  });

  suiteTeardown(async () => {
    await vscode.workspace.fs.delete(vscode.Uri.joinPath(root(), FIXTURE), { recursive: true });
    if (!hadVscodeFolder) {
      await vscode.workspace.fs.delete(vscode.Uri.joinPath(root(), '.vscode'), {
        recursive: true,
      });
    }
    const target = vscode.ConfigurationTarget.Global;
    await config().update(SETTING_KEYS.llmProvider, undefined, target);
    await config().update(SETTING_KEYS.llmModel, undefined, target);
    await config().update(SETTING_KEYS.llmBaseUrl, undefined, target);
  });

  test('the test is not empty: secret and unrelated files are on the shortlist, or not, as meant', () => {
    const shortlister = new Shortlister(INDEX.files);
    const paths = new Set(
      TASKS.flatMap((t) => shortlister.shortlist({ title: t.title }).map((c) => c.file.path)),
    );
    assert.ok(paths.has(FILES.login.path));
    assert.ok(paths.has(FILES.env.path), 'the .env file is offered, so skipping it is tested');
    assert.ok(paths.has(FILES.credentials.path));
    assert.ok(!paths.has(FILES.billing.path));
  });

  test('off: no code in any request, and nobody is asked', async () => {
    await setSharing('off');
    const { run, questions } = await newWorkspace();
    const service = await run('once');

    assert.deepStrictEqual(service.kinds(), ['mapping', 'mapping', 'mapping', 'recheck']);
    assertNoCode(service);
    assert.deepStrictEqual(questions, []);
  });

  test('on request: "No" or closing the question sends the outline only', async () => {
    for (const answer of ['no', undefined] as const) {
      const { run, questions } = await newWorkspace();
      const service = await run(answer);

      assert.strictEqual(questions.length, 1, 'asked once per run');
      assertNoCode(service);
    }
  });

  test('on request: the question lists only files that may be sent, never secret ones', async () => {
    const { run, questions } = await newWorkspace();
    await run('no');

    assert.deepStrictEqual(questions, [[FILES.login.path]]);
  });

  test('on request: "Allow once" sends only the shortlisted file, and asks again next time', async () => {
    const { run, questions } = await newWorkspace();
    const first = await run('once');
    assertOnlyAllowedCode(first);
    assert.deepStrictEqual(first.kinds(), ['mapping', 'mapping', 'mapping', 'recheck']);

    const second = await run('no');
    assert.strictEqual(questions.length, 2);
    assertNoCode(second);
  });

  test('on request: "Always for this workspace" counts for that service only', async () => {
    const { run, questions } = await newWorkspace();
    assertOnlyAllowedCode(await run('workspace'));
    assertOnlyAllowedCode(await run('no'));
    assert.strictEqual(questions.length, 1, 'not asked again for Anthropic');

    await setService('openai-compatible', 'gpt-test', 'https://api.openai.com/v1');
    const openAi = await run('no');
    assert.strictEqual(questions.length, 2, 'a different service is asked');
    assertNoCode(openAi);
  });

  test('always: code from shortlisted files only, never secrets, without asking', async () => {
    await setSharing('always');
    const { run, questions } = await newWorkspace();
    assertOnlyAllowedCode(await run('no'));
    assert.deepStrictEqual(questions, []);
  });

  test('a service on this computer gets code without asking, but off still means off', async () => {
    await setService('openai-compatible', 'llama-test', 'http://localhost:11434/v1');
    const { run, questions } = await newWorkspace();
    assertOnlyAllowedCode(await run('no'));
    assert.deepStrictEqual(questions, []);

    await setSharing('off');
    assertNoCode(await run('once'));
    assert.deepStrictEqual(questions, []);
  });

  test('a workspace setting can make sharing stricter, never looser', async () => {
    await setSharing('always');
    await setSharing('off', vscode.ConfigurationTarget.Workspace);
    let ctx = await newWorkspace();
    assertNoCode(await ctx.run('once'));
    assert.deepStrictEqual(ctx.questions, []);

    await setSharing('off');
    await setSharing('always', vscode.ConfigurationTarget.Workspace);
    ctx = await newWorkspace();
    assertNoCode(await ctx.run('once'));
    assert.deepStrictEqual(ctx.questions, []);
  });

  test('Check AI Connection sends no code and no tasks', async () => {
    await setSharing('always');
    const { llm, services } = await newWorkspace();
    await llm.checkConnection();

    const sent = new Sent(services[0].requests);
    assertNoCode(sent);
    assert.ok(!sent.text().includes('login'), 'task text was sent');
  });

  test('what was sent is still a usable mapping', async () => {
    await setSharing('always');
    const { run, mappings, board } = await newWorkspace();
    await run();
    assert.strictEqual(mappings.get(board.id, 'T-1')?.targets[0].symbol, 'checkPassword');
    assert.ok(mappings.get(board.id, 'T-1')?.targets[0].correction, 'fixed on re-check');
  });
});
