import * as assert from 'assert';
import { LlmError, OpenAiCompatibleProvider, stripCodeFence } from '../../ai';
import type { LlmErrorKind, LlmRequest } from '../../ai';

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** A fake network: records each request and answers with the next canned response. */
function fakeFetch(...responses: (Response | Error)[]) {
  const sent: Sent[] = [];
  const fetch = (input: string, init: RequestInit): Promise<Response> => {
    sent.push({
      url: input,
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    });
    const next = responses.shift() ?? new Error('no more canned responses');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { fetch, sent };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function completion(content: unknown, overrides: Record<string, unknown> = {}): Response {
  return json(200, {
    id: 'chatcmpl-1',
    model: 'gpt-test-2026',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 90, completion_tokens: 7 },
    ...overrides,
  });
}

function apiError(status: number, message: string, headers: Record<string, string> = {}) {
  return json(status, { error: { message, type: 'invalid_request_error' } }, headers);
}

const SCHEMA = {
  type: 'object',
  properties: { ok: { type: 'boolean' } },
  required: ['ok'],
  additionalProperties: false,
};

const REQUEST: LlmRequest = {
  system: 'Map tasks to files.',
  prompt: 'Task T-1: Add rate limiting to login.',
  schema: SCHEMA,
  maxTokens: 2000,
  effort: 'medium',
  retries: 0,
};

function provider(net: ReturnType<typeof fakeFetch>, options: { apiKey?: string } = {}) {
  const waits: number[] = [];
  const p = new OpenAiCompatibleProvider({
    baseUrl: 'https://api.test/v1/',
    model: 'gpt-test',
    apiKey: 'apiKey' in options ? options.apiKey : 'sk-test',
    label: 'Test AI',
    fetch: net.fetch,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });
  return Object.assign(p, { waits });
}

async function rejectsWith(promise: Promise<unknown>, kind: LlmErrorKind): Promise<LlmError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof LlmError, `expected an LlmError, got ${String(error)}`);
    assert.strictEqual(error.kind, kind, error.message);
    return error;
  }
  assert.fail(`expected a ${kind} error`);
}

suite('OpenAiCompatibleProvider', () => {
  test('sends one chat completion with the key, the model and the schema', async () => {
    const net = fakeFetch(completion('{"ok":true}'));
    const response = await provider(net).complete(REQUEST);

    assert.deepStrictEqual(response, {
      text: '{"ok":true}',
      model: 'gpt-test-2026',
      usage: { inputTokens: 90, outputTokens: 7 },
    });
    const [{ url, headers, body }] = net.sent;
    assert.strictEqual(url, 'https://api.test/v1/chat/completions');
    assert.strictEqual(headers.get('authorization'), 'Bearer sk-test');
    assert.strictEqual(body.model, 'gpt-test');
    assert.strictEqual(body.max_tokens, 2000);
    const messages = body.messages as { role: string; content: string }[];
    assert.strictEqual(messages[0].role, 'system');
    assert.ok(messages[0].content.startsWith('Map tasks to files.'));
    assert.ok(messages[0].content.includes('JSON Schema'), 'the schema is in the instructions too');
    assert.deepStrictEqual(messages[1], { role: 'user', content: REQUEST.prompt });
    assert.deepStrictEqual(body.response_format, {
      type: 'json_schema',
      json_schema: { name: 'reply', schema: SCHEMA, strict: true },
    });
    assert.ok(!('reasoning_effort' in body), 'effort is not sent: most services reject it');
  });

  test('plain-text requests carry no schema; local services get no key header', async () => {
    const net = fakeFetch(completion('a patch'));
    await provider(net, { apiKey: undefined }).complete({ ...REQUEST, schema: undefined });
    const [{ headers, body }] = net.sent;
    assert.strictEqual(headers.get('authorization'), null);
    assert.ok(!('response_format' in body));
  });

  test('drops response_format for a service that rejects it, from then on', async () => {
    const net = fakeFetch(
      apiError(400, "Invalid parameter: 'response_format' of type 'json_schema' is not supported"),
      completion('{"ok":true}'),
      completion('{"ok":false}'),
    );
    const p = provider(net);
    assert.strictEqual((await p.complete(REQUEST)).text, '{"ok":true}');
    await p.complete(REQUEST);
    assert.ok('response_format' in net.sent[0].body);
    assert.ok(!('response_format' in net.sent[1].body));
    assert.ok(!('response_format' in net.sent[2].body), 'remembered for later requests');
  });

  test('switches to max_completion_tokens when the service asks for it', async () => {
    const net = fakeFetch(
      apiError(400, "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead."),
      completion('{"ok":true}'),
    );
    await provider(net).complete(REQUEST);
    assert.strictEqual(net.sent[1].body.max_completion_tokens, 2000);
    assert.ok(!('max_tokens' in net.sent[1].body));
  });

  test('other 400s are not retried', async () => {
    const net = fakeFetch(apiError(400, 'prompt is too long'));
    const error = await rejectsWith(provider(net).complete(REQUEST), 'bad_request');
    assert.ok(error.message.includes('prompt is too long'), error.message);
    assert.strictEqual(net.sent.length, 1);
  });

  test('unwraps JSON a model put in a code fence', async () => {
    const net = fakeFetch(completion('```json\n{"ok":true}\n```'));
    assert.strictEqual((await provider(net).complete(REQUEST)).text, '{"ok":true}');
    assert.strictEqual(stripCodeFence('no fence'), 'no fence');
  });

  test('reads content sent as a list of text parts', async () => {
    const net = fakeFetch(
      completion([
        { type: 'text', text: '{"ok":' },
        { type: 'text', text: 'true}' },
      ]),
    );
    assert.strictEqual((await provider(net).complete(REQUEST)).text, '{"ok":true}');
  });

  test('turns stop reasons into errors', async () => {
    const cases: [Response, LlmErrorKind][] = [
      [
        completion('{"ok"', {
          choices: [{ message: { content: '{"ok"' }, finish_reason: 'length' }],
        }),
        'truncated',
      ],
      [
        completion('', {
          choices: [{ message: { content: null, refusal: 'No.' }, finish_reason: 'stop' }],
        }),
        'refused',
      ],
      [
        completion('', {
          choices: [{ message: { content: '' }, finish_reason: 'content_filter' }],
        }),
        'refused',
      ],
      [completion('   '), 'empty'],
      [new Response('<html>not an API</html>', { status: 200 }), 'bad_request'],
    ];
    for (const [response, kind] of cases) {
      await rejectsWith(provider(fakeFetch(response)).complete(REQUEST), kind);
    }
  });

  test('maps HTTP errors to kinds the caller can act on', async () => {
    const cases: [number, LlmErrorKind][] = [
      [401, 'auth'],
      [403, 'auth'],
      [404, 'bad_request'],
      [408, 'timeout'],
      [429, 'rate_limit'],
      [500, 'server'],
      [503, 'overloaded'],
    ];
    for (const [status, kind] of cases) {
      const error = await rejectsWith(
        provider(fakeFetch(apiError(status, `status ${status}`))).complete(REQUEST),
        kind,
      );
      assert.strictEqual(error.status, status);
    }
    const missing = await rejectsWith(
      provider(fakeFetch(apiError(404, 'model not found'))).complete(REQUEST),
      'bad_request',
    );
    assert.ok(missing.message.includes('gpt-test'), 'names the model it could not find');
  });

  test('retries rate limits and dropped connections, waiting as the server asks', async () => {
    const net = fakeFetch(
      apiError(429, 'slow down', { 'retry-after': '3' }),
      new TypeError('fetch failed'),
      completion('{"ok":true}'),
    );
    const p = provider(net);
    const response = await p.complete({ ...REQUEST, retries: 2 });
    assert.strictEqual(response.text, '{"ok":true}');
    assert.strictEqual(net.sent.length, 3);
    assert.deepStrictEqual(p.waits, [3000, 2000]);
  });

  test('gives up after the allowed retries', async () => {
    const net = fakeFetch(apiError(500, 'a'), apiError(500, 'b'));
    const error = await rejectsWith(provider(net).complete({ ...REQUEST, retries: 1 }), 'server');
    assert.ok(error.retryable);
    assert.strictEqual(net.sent.length, 2);
  });

  test('a failed connection is a network error that names the service', async () => {
    const error = await rejectsWith(
      provider(fakeFetch(new TypeError('fetch failed'))).complete(REQUEST),
      'network',
    );
    assert.ok(error.message.includes('Test AI'), error.message);
  });

  test('a cancelled request is not sent, and a cancel mid-request is reported as such', async () => {
    const before = new AbortController();
    before.abort();
    const net = fakeFetch(completion('{"ok":true}'));
    await rejectsWith(provider(net).complete(REQUEST, before.signal), 'cancelled');
    assert.strictEqual(net.sent.length, 0);

    const during = new AbortController();
    const slow = new OpenAiCompatibleProvider({
      baseUrl: 'https://api.test/v1',
      model: 'gpt-test',
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          during.abort();
        }),
    });
    await rejectsWith(slow.complete(REQUEST, during.signal), 'cancelled');
  });

  test('a request that takes too long times out', async () => {
    const slow = new OpenAiCompatibleProvider({
      baseUrl: 'https://api.test/v1',
      model: 'gpt-test',
      timeoutMs: 10,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    await rejectsWith(slow.complete(REQUEST), 'timeout');
  });
});
