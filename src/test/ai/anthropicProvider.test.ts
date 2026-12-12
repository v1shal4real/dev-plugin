import * as assert from 'assert';
import { AnthropicProvider, DEFAULT_ANTHROPIC_MODEL, LlmError } from '../../ai';
import type { LlmErrorKind, LlmRequest } from '../../ai';

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** A fake network: records each request and answers with the next canned response. */
function fakeFetch(...responses: (Response | Error)[]) {
  const sent: Sent[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    sent.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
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

function message(overrides: Record<string, unknown> = {}): Response {
  return json(200, {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text: '{"results":[]}' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 120, output_tokens: 8 },
    ...overrides,
  });
}

function apiError(status: number, headers: Record<string, string> = {}): Response {
  return json(
    status,
    { type: 'error', error: { type: 'api_error', message: `status ${status}` } },
    headers,
  );
}

const REQUEST: LlmRequest = {
  system: 'Map tasks to files.',
  prompt: 'Task T-1: Add rate limiting to login. Files: src/auth/login.ts',
  schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  maxTokens: 2000,
  effort: 'medium',
  retries: 0,
};

function provider(fetch: ReturnType<typeof fakeFetch>['fetch'], model?: string) {
  return new AnthropicProvider({
    apiKey: 'sk-ant-test',
    model,
    fetch,
    baseURL: 'https://api.test',
  });
}

async function rejectsWith(promise: Promise<unknown>, kind: LlmErrorKind): Promise<LlmError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof LlmError, `expected an LlmError, got ${String(error)}`);
    assert.strictEqual(error.kind, kind);
    return error;
  }
  assert.fail(`expected a ${kind} error`);
}

suite('AnthropicProvider', () => {
  test('uses Claude Opus 5.5 unless a model is given', () => {
    assert.strictEqual(DEFAULT_ANTHROPIC_MODEL, 'claude-opus-5-5');
    assert.strictEqual(provider(fakeFetch().fetch).model, 'claude-opus-5-5');
    assert.strictEqual(provider(fakeFetch().fetch, '  ').model, 'claude-opus-5-5');
    assert.strictEqual(provider(fakeFetch().fetch, 'claude-sonnet-5-5').model, 'claude-sonnet-5-5');
  });

  test('sends the request as one Messages API call with the key in a header', async () => {
    const net = fakeFetch(message());
    await provider(net.fetch).complete(REQUEST);

    assert.strictEqual(net.sent.length, 1);
    const [{ url, headers, body }] = net.sent;
    assert.ok(url.startsWith('https://api.test/v1/messages'), url);
    // The SDK sends the key as a bearer token (older versions used x-api-key).
    const auth = headers.get('x-api-key') ?? headers.get('authorization');
    assert.ok(auth?.endsWith('sk-ant-test'), `key header: ${auth}`);
    assert.strictEqual(body.model, 'claude-opus-5-5');
    assert.strictEqual(body.max_tokens, 2000);
    assert.strictEqual(body.system, REQUEST.system);
    assert.deepStrictEqual(body.messages, [{ role: 'user', content: REQUEST.prompt }]);
    assert.deepStrictEqual(body.output_config, {
      effort: 'medium',
      format: { type: 'json_schema', schema: REQUEST.schema },
    });
    // Thinking stays adaptive (the model's default); it cannot be turned off on this model.
    assert.ok(!('thinking' in body));
  });

  test('asks for a server-side fallback on models that can decline', async () => {
    const net = fakeFetch(message());
    await provider(net.fetch).complete(REQUEST);
    assert.strictEqual(net.sent[0].body.fallbacks, 'default');
    assert.match(
      net.sent[0].headers.get('anthropic-beta') ?? '',
      /server-side-fallback-2026-07-01/,
    );
  });

  test('sends no fallback for other models', async () => {
    const net = fakeFetch(message({ model: 'claude-haiku-5-5' }));
    await provider(net.fetch, 'claude-haiku-5-5').complete(REQUEST);
    assert.ok(!('fallbacks' in net.sent[0].body));
    assert.strictEqual(net.sent[0].headers.get('anthropic-beta'), null);
  });

  test('leaves out output_config when there is no schema or effort', async () => {
    const net = fakeFetch(message());
    await provider(net.fetch).complete({ system: 's', prompt: 'p', maxTokens: 10 });
    assert.ok(!('output_config' in net.sent[0].body));
  });

  test('returns the text, the model that answered and the token counts', async () => {
    const net = fakeFetch(
      message({
        model: 'claude-opus-5',
        content: [
          { type: 'thinking', thinking: '', signature: 'sig' },
          { type: 'text', text: '{"results":' },
          { type: 'text', text: '[]}' },
        ],
      }),
    );
    const response = await provider(net.fetch).complete(REQUEST);
    assert.deepStrictEqual(response, {
      text: '{"results":[]}',
      model: 'claude-opus-5',
      usage: { inputTokens: 120, outputTokens: 8 },
    });
  });

  test('a refusal, a cut-off reply and an empty reply are errors', async () => {
    const net = fakeFetch(
      message({ stop_reason: 'refusal', content: [] }),
      message({ stop_reason: 'max_tokens' }),
      message({ content: [{ type: 'text', text: '  ' }] }),
    );
    const llm = provider(net.fetch);
    assert.strictEqual((await rejectsWith(llm.complete(REQUEST), 'refused')).retryable, false);
    assert.strictEqual((await rejectsWith(llm.complete(REQUEST), 'truncated')).retryable, false);
    await rejectsWith(llm.complete(REQUEST), 'empty');
  });

  test('maps HTTP errors to kinds the caller can act on', async () => {
    const net = fakeFetch(
      apiError(401),
      apiError(403),
      apiError(429, { 'retry-after': '7' }),
      apiError(529),
      apiError(500),
      apiError(400),
    );
    const llm = provider(net.fetch);

    const auth = await rejectsWith(llm.complete(REQUEST), 'auth');
    assert.strictEqual(auth.retryable, false);
    assert.strictEqual(auth.status, 401);
    await rejectsWith(llm.complete(REQUEST), 'auth');

    const limited = await rejectsWith(llm.complete(REQUEST), 'rate_limit');
    assert.strictEqual(limited.retryable, true);
    assert.strictEqual(limited.retryAfterMs, 7000);

    assert.strictEqual((await rejectsWith(llm.complete(REQUEST), 'overloaded')).retryable, true);
    assert.strictEqual((await rejectsWith(llm.complete(REQUEST), 'server')).retryable, true);
    assert.strictEqual((await rejectsWith(llm.complete(REQUEST), 'bad_request')).retryable, false);
  });

  test('retries a rate limit itself when asked to', async () => {
    const net = fakeFetch(apiError(429, { 'retry-after': '0' }), message());
    const response = await provider(net.fetch).complete({ ...REQUEST, retries: 1 });
    assert.strictEqual(response.text, '{"results":[]}');
    assert.strictEqual(net.sent.length, 2);
  });

  test('a dropped connection is a retryable network error', async () => {
    const net = fakeFetch(new TypeError('fetch failed'));
    const error = await rejectsWith(provider(net.fetch).complete(REQUEST), 'network');
    assert.strictEqual(error.retryable, true);
  });

  test('an aborted request is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const net = fakeFetch(message());
    await rejectsWith(provider(net.fetch).complete(REQUEST, controller.signal), 'cancelled');
  });
});
