import * as assert from 'assert';
import type * as vscode from 'vscode';
import {
  AI_SERVICES,
  ApiKeyStore,
  apiKeyId,
  checkBaseUrl,
  checkModelName,
  findService,
  needsApiKey,
  runAiSetup,
  serviceLabel,
} from '../../ai';
import type { SetupUi } from '../../ai';
import type { ResolvedLlmSettings } from '../../settings';
import { MemorySecretStorage } from '../helpers/memorySecrets';

/** One scripted answer per box, in order: a label to pick, text to type, or undefined to close it. */
type Answer = string | undefined;

/** Fake boxes that answer from a script and record what they showed. */
function scriptedUi(...answers: Answer[]) {
  const shown: { kind: 'pick' | 'ask'; title?: string; labels?: string[]; value?: string }[] = [];
  const next = (): Answer => {
    assert.ok(answers.length > 0, 'a box was shown that the test did not expect');
    return answers.shift();
  };
  const ui: SetupUi = {
    pick<T extends vscode.QuickPickItem>(items: readonly T[], options: vscode.QuickPickOptions) {
      shown.push({ kind: 'pick', title: options.title, labels: items.map((i) => i.label) });
      const answer = next();
      const item = items.find((i) => i.label === answer);
      assert.ok(answer === undefined || item, `no item "${answer}"`);
      return Promise.resolve(item);
    },
    ask(options: vscode.InputBoxOptions) {
      shown.push({ kind: 'ask', title: options.title, value: options.value });
      const answer = next();
      if (answer !== undefined) {
        assert.strictEqual(options.validateInput?.(answer) ?? undefined, undefined, answer);
      }
      return Promise.resolve(answer);
    },
  };
  return { ui, shown, left: () => answers.length };
}

function setup(...answers: Answer[]) {
  const keys = new ApiKeyStore(new MemorySecretStorage());
  const saved: ResolvedLlmSettings[] = [];
  const script = scriptedUi(...answers);
  const run = (current?: ResolvedLlmSettings) =>
    runAiSetup(keys, {
      ui: script.ui,
      current,
      save: (settings) => {
        saved.push(settings);
        return Promise.resolve();
      },
    });
  return { keys, saved, run, ...script };
}

suite('AI setup', () => {
  test('asks service, then model, then key, with nothing pre-chosen', async () => {
    const t = setup('Anthropic (Claude)', 'Claude Sonnet 5.5', 'sk-ant-typed');
    const settings = await t.run();

    assert.deepStrictEqual(settings, { provider: 'anthropic', model: 'claude-sonnet-5-5' });
    assert.deepStrictEqual(t.saved, [settings]);
    assert.strictEqual(await t.keys.get('anthropic'), 'sk-ant-typed');
    assert.deepStrictEqual(
      t.shown.map((box) => box.title),
      [
        'Task Mapper: Which AI service? (1/3)',
        'Task Mapper: Which model? (2/3)',
        'Task Mapper: Anthropic (Claude) API key (3/3)',
      ],
    );
    assert.strictEqual(t.left(), 0);
  });

  test('offers every service, and a list of Claude models plus "Other model…"', async () => {
    const t = setup(undefined);
    await t.run();
    assert.deepStrictEqual(
      t.shown[0].labels,
      AI_SERVICES.map((s) => s.label),
    );

    const claude = setup('Anthropic (Claude)', undefined);
    await claude.run();
    const models = claude.shown[1].labels ?? [];
    assert.ok(models.includes('Claude Opus 5.5'));
    assert.ok(models.includes('Claude Haiku 5.5'));
    assert.strictEqual(models[models.length - 1], 'Other model…');
  });

  test('"Other model…" lets the user type any model name', async () => {
    const t = setup('Anthropic (Claude)', 'Other model…', 'claude-opus-4-8', 'sk-ant-1');
    assert.deepStrictEqual(await t.run(), { provider: 'anthropic', model: 'claude-opus-4-8' });
  });

  test('an OpenAI-compatible service saves its address and keeps its own key', async () => {
    const t = setup('OpenAI', 'gpt-test', 'sk-openai');
    const settings = await t.run();
    assert.deepStrictEqual(settings, {
      provider: 'openai-compatible',
      model: 'gpt-test',
      baseUrl: 'https://api.openai.com/v1',
    });
    assert.strictEqual(await t.keys.get('openai-compatible@api.openai.com'), 'sk-openai');
    assert.strictEqual(await t.keys.get('anthropic'), undefined);
    assert.strictEqual(t.shown[1].kind, 'ask', 'model names are typed for services without a list');
  });

  test('Ollama asks for no key', async () => {
    const t = setup('Ollama (on this computer)', 'llama3.2');
    const settings = await t.run();
    assert.deepStrictEqual(settings, {
      provider: 'openai-compatible',
      model: 'llama3.2',
      baseUrl: 'http://localhost:11434/v1',
    });
    assert.strictEqual(t.shown.length, 2);
  });

  test('another service asks for its address first', async () => {
    const t = setup(
      'Another OpenAI-compatible service…',
      'https://llm.example.com/v1/',
      'company-model',
      'key-1',
    );
    assert.deepStrictEqual(await t.run(), {
      provider: 'openai-compatible',
      model: 'company-model',
      baseUrl: 'https://llm.example.com/v1',
    });
    assert.strictEqual(await t.keys.get('openai-compatible@llm.example.com'), 'key-1');
  });

  test('closing a box before the model is picked saves nothing', async () => {
    for (const answers of [[undefined], ['Anthropic (Claude)', undefined], ['OpenAI', undefined]]) {
      const t = setup(...answers);
      assert.strictEqual(await t.run(), undefined);
      assert.deepStrictEqual(t.saved, []);
    }
  });

  test('closing the key box keeps the service and model', async () => {
    const t = setup('Anthropic (Claude)', 'Claude Haiku 5.5', undefined);
    assert.deepStrictEqual(await t.run(), { provider: 'anthropic', model: 'claude-haiku-5-5' });
    assert.strictEqual(t.saved.length, 1);
    assert.strictEqual(await t.keys.has('anthropic'), false);
  });

  test('skips the key box when that service already has a key', async () => {
    const t = setup('Anthropic (Claude)', 'Claude Opus 5.5');
    await t.keys.set('anthropic', 'sk-ant-old');
    await t.run();
    assert.strictEqual(t.shown.length, 2);
    assert.strictEqual(await t.keys.get('anthropic'), 'sk-ant-old');
  });

  test('marks the current choice and starts typed boxes from it', async () => {
    const t = setup('OpenAI', 'gpt-new', 'sk-openai');
    await t.run({
      provider: 'openai-compatible',
      model: 'gpt-old',
      baseUrl: 'https://api.openai.com/v1',
    });
    assert.strictEqual(t.shown[1].value, 'gpt-old');

    const other = setup('Groq', 'llama-x', 'gsk');
    await other.run({ provider: 'anthropic', model: 'claude-opus-5-5' });
    assert.strictEqual(
      other.shown[1].value,
      undefined,
      "another service's model is not carried over",
    );
  });
});

suite('AI services', () => {
  test('are found by address, and unknown addresses count as "another service"', () => {
    assert.strictEqual(findService({ provider: 'anthropic' }).id, 'anthropic');
    assert.strictEqual(
      findService({ provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1/' }).id,
      'openai',
    );
    const custom = {
      provider: 'openai-compatible' as const,
      baseUrl: 'https://llm.example.com/v1',
    };
    assert.strictEqual(findService(custom).id, 'custom');
    assert.strictEqual(serviceLabel(custom), 'llm.example.com');
    assert.strictEqual(serviceLabel({ provider: 'anthropic' }), 'Anthropic (Claude)');
  });

  test('need a key unless they run on this computer', () => {
    assert.strictEqual(needsApiKey({ provider: 'anthropic' }), true);
    assert.strictEqual(
      needsApiKey({ provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' }),
      true,
    );
    assert.strictEqual(
      needsApiKey({ provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1' }),
      false,
    );
  });

  test('store one key per service', () => {
    assert.strictEqual(apiKeyId({ provider: 'anthropic' }), 'anthropic');
    assert.strictEqual(
      apiKeyId({ provider: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1' }),
      'openai-compatible@api.groq.com',
    );
  });

  test('every listed service has a usable https address, except local and custom ones', () => {
    for (const service of AI_SERVICES) {
      if (service.baseUrl) {
        assert.strictEqual(checkBaseUrl(service.baseUrl), undefined, service.id);
      }
      if (service.baseUrl?.startsWith('http://')) {
        assert.strictEqual(needsApiKey(service), false, service.id);
      }
    }
  });

  test('typed addresses and model names are checked', () => {
    assert.strictEqual(checkBaseUrl('https://api.example.com/v1'), undefined);
    assert.strictEqual(checkBaseUrl('http://localhost:11434/v1'), undefined);
    assert.ok(checkBaseUrl('http://api.example.com/v1'), 'no plain http off this computer');
    assert.ok(checkBaseUrl('api.example.com'));
    assert.ok(checkBaseUrl('ftp://example.com'));
    assert.strictEqual(checkModelName('llama3.2:8b'), undefined);
    assert.ok(checkModelName(' '));
    assert.ok(checkModelName('gpt x'));
  });
});
