import * as assert from 'assert';
import {
  ApiKeyStore,
  LlmClient,
  LlmError,
  MAPPING_RESPONSE_SCHEMA,
  PROGRESS_RESPONSE_SCHEMA,
  RECHECK_RESPONSE_SCHEMA,
  askForApiKey,
  checkApiKey,
  secretKey,
} from '../../ai';
import type { JsonSchema, LlmProvider, LlmRequest, LlmResponse } from '../../ai';
import { checkAiConnection } from '../../commands/apiKey';
import type { LlmSettings, ResolvedLlmSettings } from '../../settings';
import { getLlmSettings, resolveLlmSettings } from '../../settings';
import { useTestLogger } from '../helpers/logger';
import { MemorySecretStorage } from '../helpers/memorySecrets';

/** A provider that records requests and answers from a script. */
class FakeProvider implements LlmProvider {
  readonly id = 'anthropic' as const;
  readonly requests: LlmRequest[] = [];
  constructor(
    readonly model: string,
    readonly apiKey: string | undefined,
    private readonly answer: () => Promise<LlmResponse> = () =>
      Promise.resolve({ text: 'OK', model, usage: { inputTokens: 1, outputTokens: 1 } }),
  ) {}

  complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(request);
    return this.answer();
  }
}

const CLAUDE: LlmSettings = { provider: 'anthropic', model: 'claude-sonnet-5-5' };

function setup(
  options: {
    key?: string;
    typed?: string;
    settings?: LlmSettings;
    /** What the setup returns; undefined means the user closed it. */
    setupResult?: ResolvedLlmSettings;
  } = {},
) {
  const secrets = new MemorySecretStorage();
  const keys = new ApiKeyStore(secrets);
  const built: FakeProvider[] = [];
  let asked = 0;
  let setups = 0;
  let settings: LlmSettings = options.settings ?? CLAUDE;
  const client = new LlmClient(keys, {
    readSettings: () => settings,
    createProvider: (s, key) => {
      const provider = new FakeProvider(s.model, key);
      built.push(provider);
      return provider;
    },
    askForKey: async (target) => {
      asked++;
      return askForApiKey(keys, target, () => Promise.resolve(options.typed));
    },
    runSetup: () => {
      setups++;
      if (options.setupResult) {
        settings = options.setupResult;
      }
      return Promise.resolve(options.setupResult);
    },
  });
  const ready = options.key ? keys.set('anthropic', options.key) : Promise.resolve();
  return {
    secrets,
    keys,
    client,
    built,
    asked: () => asked,
    setups: () => setups,
    useSettings: (next: LlmSettings) => (settings = next),
    ready,
  };
}

async function rejectsWith(promise: Promise<unknown>, kind: string): Promise<void> {
  await assert.rejects(promise, (error) => error instanceof LlmError && error.kind === kind);
}

/** Structured output needs every object to list all its fields as required and allow no others. */
function assertStrict(schema: JsonSchema, where = 'schema'): void {
  if (schema.type === 'object') {
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
    assert.strictEqual(schema.additionalProperties, false, `${where} allows extra fields`);
    assert.deepStrictEqual(
      [...((schema.required as string[]) ?? [])].sort(),
      Object.keys(properties).sort(),
      `${where} must require every field`,
    );
    for (const [name, child] of Object.entries(properties)) {
      assertStrict(child, `${where}.${name}`);
    }
  }
  if (schema.items) {
    assertStrict(schema.items as JsonSchema, `${where}[]`);
  }
  for (const option of (schema.anyOf as JsonSchema[] | undefined) ?? []) {
    assertStrict(option, where);
  }
  for (const banned of ['minimum', 'maximum', 'minLength', 'maxLength']) {
    assert.ok(!(banned in schema), `${where} uses ${banned}, which structured output rejects`);
  }
}

suite('API keys', () => {
  test('are kept in SecretStorage per service, trimmed', async () => {
    const secrets = new MemorySecretStorage();
    const keys = new ApiKeyStore(secrets);
    assert.strictEqual(await keys.get('anthropic'), undefined);

    await keys.set('anthropic', '  sk-ant-abc \n');
    assert.strictEqual(await secrets.get(secretKey('anthropic')), 'sk-ant-abc');
    assert.strictEqual(await keys.get('anthropic'), 'sk-ant-abc');
    assert.strictEqual(await keys.has('anthropic'), true);

    await keys.delete('anthropic');
    assert.strictEqual(await keys.has('anthropic'), false);
  });

  test('an empty key is refused', async () => {
    const keys = new ApiKeyStore(new MemorySecretStorage());
    await assert.rejects(keys.set('anthropic', '   '));
    assert.strictEqual(checkApiKey(''), 'Paste your API key.');
    assert.strictEqual(checkApiKey('sk ant'), 'An API key has no spaces.');
    assert.strictEqual(checkApiKey('sk-ant-abc'), undefined);
  });

  test('asking saves what was typed, and nothing if the box is dismissed', async () => {
    const keys = new ApiKeyStore(new MemorySecretStorage());
    assert.strictEqual(
      await askForApiKey(keys, { provider: 'anthropic' }, () => Promise.resolve(undefined)),
      undefined,
    );
    assert.strictEqual(await keys.has('anthropic'), false);

    let password: boolean | undefined;
    const saved = await askForApiKey(keys, { provider: 'anthropic' }, (options) => {
      password = options.password;
      return Promise.resolve(' sk-ant-typed ');
    });
    assert.strictEqual(saved, 'sk-ant-typed');
    assert.strictEqual(password, true, 'the key is typed into a password box');
    assert.strictEqual(await keys.get('anthropic'), 'sk-ant-typed');

    const groq = {
      provider: 'openai-compatible' as const,
      baseUrl: 'https://api.groq.com/openai/v1',
    };
    let prompt = '';
    await askForApiKey(keys, groq, (options) => {
      prompt = options.prompt ?? '';
      return Promise.resolve('gsk-typed');
    });
    assert.ok(prompt.includes('Groq'), prompt);
    assert.strictEqual(await keys.get('openai-compatible@api.groq.com'), 'gsk-typed');
    assert.strictEqual(
      await keys.get('anthropic'),
      'sk-ant-typed',
      'each service keeps its own key',
    );
  });

  test('changes are reported', async () => {
    const keys = new ApiKeyStore(new MemorySecretStorage());
    const seen: string[] = [];
    const listener = keys.onDidChange((provider) => seen.push(provider));
    await keys.set('anthropic', 'sk-ant-1');
    await keys.delete('anthropic');
    listener.dispose();
    assert.deepStrictEqual(seen, ['anthropic', 'anthropic']);
  });
});

suite('LlmClient', () => {
  test('asks for a missing key once, saves it and uses it', async () => {
    const t = setup({ typed: 'sk-ant-new' });
    const response = await t.client.checkConnection();
    assert.strictEqual(response.text, 'OK');
    assert.strictEqual(t.asked(), 1);
    assert.strictEqual(t.built[0].apiKey, 'sk-ant-new');
    assert.strictEqual(await t.keys.get('anthropic'), 'sk-ant-new');

    await t.client.checkConnection();
    assert.strictEqual(t.asked(), 1, 'the saved key is reused');
    assert.strictEqual(t.built.length, 1, 'the provider is reused');
  });

  test('fails with no_api_key if the user dismisses the prompt', async () => {
    const t = setup();
    await rejectsWith(t.client.sendMappingRequest({ system: 's', prompt: 'p' }), 'no_api_key');
    assert.strictEqual(t.built.length, 0, 'nothing is sent without a key');
  });

  test('does not ask when told not to', async () => {
    const t = setup({ typed: 'sk-ant-new' });
    await rejectsWith(t.client.getProvider(false), 'no_api_key');
    assert.strictEqual(t.asked(), 0);
  });

  test('with no service or model chosen, runs the setup first', async () => {
    const t = setup({ settings: {}, setupResult: CLAUDE as ResolvedLlmSettings, key: 'sk-ant-1' });
    await t.ready;
    const provider = await t.client.getProvider();
    assert.strictEqual(t.setups(), 1);
    assert.strictEqual(provider.model, 'claude-sonnet-5-5');
    await t.client.getProvider();
    assert.strictEqual(t.setups(), 1, 'the setup runs only while nothing is chosen');
  });

  test('a service without a model still counts as not chosen', async () => {
    const t = setup({ settings: { provider: 'anthropic' } });
    await rejectsWith(t.client.getProvider(), 'not_configured');
    assert.strictEqual(t.setups(), 1);
  });

  test('fails with not_configured if the setup is closed, and sends nothing', async () => {
    const t = setup({ settings: {} });
    await rejectsWith(t.client.checkConnection(), 'not_configured');
    assert.strictEqual(t.built.length, 0);
    await rejectsWith(t.client.getProvider(false), 'not_configured');
    assert.strictEqual(t.setups(), 1, 'not asked when told not to');
  });

  test('does not ask for the key again right after the setup', async () => {
    const t = setup({ settings: {}, setupResult: CLAUDE as ResolvedLlmSettings, typed: 'sk-x' });
    await rejectsWith(t.client.getProvider(), 'no_api_key');
    assert.strictEqual(t.asked(), 0, 'the setup already offered the key box');
  });

  test('a local service needs no key', async () => {
    const t = setup({
      settings: {
        provider: 'openai-compatible',
        model: 'llama3.2',
        baseUrl: 'http://localhost:11434/v1',
      },
    });
    const provider = (await t.client.getProvider()) as FakeProvider;
    assert.strictEqual(provider.apiKey, undefined);
    assert.strictEqual(t.asked(), 0);
  });

  test('builds a new provider when the key or model changes', async () => {
    const t = setup({ key: 'sk-ant-1' });
    await t.ready;
    const first = await t.client.getProvider();
    assert.strictEqual(await t.client.getProvider(), first);

    await t.keys.set('anthropic', 'sk-ant-2');
    const second = await t.client.getProvider();
    assert.notStrictEqual(second, first);
    assert.strictEqual((second as FakeProvider).apiKey, 'sk-ant-2');

    t.useSettings({ provider: 'anthropic', model: 'claude-haiku-5-5' });
    assert.strictEqual((await t.client.getProvider()).model, 'claude-haiku-5-5');
  });

  test('each request type sends its schema, effort and budget', async () => {
    const t = setup({ key: 'sk-ant-1' });
    await t.ready;
    const prompt = { system: 'Instructions', prompt: 'Tasks and file paths' };
    await t.client.sendMappingRequest(prompt, { retries: 0 });
    await t.client.sendSuggestionRequest(prompt);
    await t.client.sendProgressRequest(prompt);
    await t.client.sendRecheckRequest(prompt);

    const [mapping, suggestion, progress, recheck] = t.built[0].requests;
    assert.strictEqual(mapping.system, 'Instructions');
    assert.strictEqual(mapping.prompt, 'Tasks and file paths');
    assert.strictEqual(mapping.schema, MAPPING_RESPONSE_SCHEMA);
    assert.strictEqual(mapping.effort, 'medium');
    assert.strictEqual(mapping.retries, 0);
    assert.strictEqual(suggestion.schema, undefined, 'a suggestion is a plain-text patch');
    assert.strictEqual(suggestion.effort, 'high');
    assert.strictEqual(progress.schema, PROGRESS_RESPONSE_SCHEMA);
    assert.strictEqual(recheck.schema, RECHECK_RESPONSE_SCHEMA);
    for (const request of t.built[0].requests) {
      assert.ok(request.maxTokens > 0);
    }
  });

  test('passes provider errors through and wraps anything else', async () => {
    const t = setup({ key: 'sk-ant-1' });
    await t.ready;
    const failing = [
      new LlmError('rate_limit', 'slow down', { retryAfterMs: 1000 }),
      new Error('boom'),
    ];
    const client = new LlmClient(t.keys, {
      readSettings: () => CLAUDE,
      createProvider: (_settings, key) =>
        new FakeProvider('m', key, () => Promise.reject(failing.shift())),
    });
    await assert.rejects(
      client.checkConnection(),
      (error) => error instanceof LlmError && error.kind === 'rate_limit' && error.retryable,
    );
    await rejectsWith(client.checkConnection(), 'network');
    client.dispose();
  });

  test('a request cancelled before it starts sends nothing', async () => {
    const t = setup({ key: 'sk-ant-1' });
    await t.ready;
    const controller = new AbortController();
    controller.abort();
    await rejectsWith(
      t.client.sendMappingRequest({ system: 's', prompt: 'p' }, { signal: controller.signal }),
      'cancelled',
    );
    assert.strictEqual(t.built.length, 0);
  });
});

suite('LLM response schemas', () => {
  test('follow the structured-output rules', () => {
    assertStrict(MAPPING_RESPONSE_SCHEMA, 'mapping');
    assertStrict(PROGRESS_RESPONSE_SCHEMA, 'progress');
    assertStrict(RECHECK_RESPONSE_SCHEMA, 'recheck');
  });
});

suite('LLM settings', () => {
  test('nothing is chosen by default', () => {
    assert.deepStrictEqual(getLlmSettings(), {
      provider: undefined,
      model: undefined,
      baseUrl: undefined,
    });
    assert.strictEqual(resolveLlmSettings(getLlmSettings()), undefined);
  });

  test('are complete only with a service, a model and, for OpenAI-compatible, an address', () => {
    assert.deepStrictEqual(resolveLlmSettings({ provider: 'anthropic', model: ' claude-x ' }), {
      provider: 'anthropic',
      model: 'claude-x',
    });
    assert.strictEqual(resolveLlmSettings({ provider: 'anthropic' }), undefined);
    assert.strictEqual(resolveLlmSettings({ model: 'claude-x' }), undefined);
    assert.strictEqual(
      resolveLlmSettings({ provider: 'openai-compatible', model: 'gpt-x' }),
      undefined,
    );
    assert.strictEqual(
      resolveLlmSettings({
        provider: 'openai-compatible',
        model: 'gpt-x',
        baseUrl: 'http://api.example.com/v1',
      }),
      undefined,
      'plain http is only allowed on this computer',
    );
    assert.deepStrictEqual(
      resolveLlmSettings({
        provider: 'openai-compatible',
        model: 'gpt-x',
        baseUrl: 'https://api.example.com/v1/',
      }),
      { provider: 'openai-compatible', model: 'gpt-x', baseUrl: 'https://api.example.com/v1' },
    );
  });
});

suite('Check AI Connection', () => {
  useTestLogger();

  test('says which model answered', async () => {
    const t = setup({ key: 'sk-ant-1', settings: { provider: 'anthropic', model: 'claude-x' } });
    await t.ready;
    assert.strictEqual(await checkAiConnection(t.client), true);
    const [request] = t.built[0].requests;
    assert.strictEqual(request.retries, 0);
    assert.ok(!request.schema);
  });

  test('reports a failure instead of throwing', async () => {
    const t = setup();
    assert.strictEqual(await checkAiConnection(t.client), false);
    const unset = setup({ settings: {} });
    assert.strictEqual(await checkAiConnection(unset.client), false);
  });
});
