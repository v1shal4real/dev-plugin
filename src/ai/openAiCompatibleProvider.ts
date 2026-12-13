import { LlmError } from './llmProvider';
import type { JsonSchema, LlmProvider, LlmRequest, LlmResponse } from './llmProvider';
import { isLocalUrl } from './services';

/** Mapping a batch can take a while when the model thinks; give it room. */
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_RETRIES = 2;
/** Never wait longer than this between retries, whatever the server asks. */
const MAX_RETRY_DELAY_MS = 30_000;

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export interface OpenAiCompatibleProviderOptions {
  /** e.g. `https://api.openai.com/v1`; `/chat/completions` is added to it. */
  baseUrl: string;
  model: string;
  /** Left out for local services such as Ollama. */
  apiKey?: string;
  /** The service's name, for error messages. */
  label?: string;
  /** For tests: replaces the network. */
  fetch?: Fetch;
  timeoutMs?: number;
  /** For tests: replaces the wait between retries. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Request fields some services reject. When a service refuses one, it is left
 * out (or swapped) from then on, so the same provider works across services:
 * - `response_format`: structured output; the schema is still in the instructions.
 * - `max_tokens`: newer OpenAI models want `max_completion_tokens` instead.
 */
type AdaptableField = 'response_format' | 'max_tokens';

/**
 * Talks to any service offering the OpenAI chat completions API: OpenAI,
 * Gemini, Mistral, DeepSeek, Groq, OpenRouter, Ollama and others.
 * Uses plain fetch, since each service differs slightly from OpenAI's own SDK.
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id = 'openai-compatible' as const;
  readonly model: string;
  private readonly url: string;
  private readonly label: string;
  private readonly fetch: Fetch;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly unsupported = new Set<AdaptableField>();

  constructor(private readonly options: OpenAiCompatibleProviderOptions) {
    this.model = options.model;
    this.url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    this.label = options.label ?? 'The AI service';
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.sleep = options.sleep ?? sleep;
  }

  async complete(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const retries = request.retries ?? DEFAULT_RETRIES;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.send(request, signal);
      } catch (error) {
        const llmError = error instanceof LlmError ? error : networkError(this.label, error);
        if (!llmError.retryable || attempt >= retries) {
          throw llmError;
        }
        const backoff = 1000 * 2 ** attempt;
        await this.sleep(Math.min(llmError.retryAfterMs ?? backoff, MAX_RETRY_DELAY_MS), signal);
      }
    }
  }

  /** One request, adjusted and re-sent if the service rejects a field it doesn't support. */
  private async send(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    for (;;) {
      const reply = await this.post(this.body(request), signal);
      if (reply.ok) {
        return this.read(reply.text, request.schema !== undefined);
      }
      const error = this.httpError(reply);
      const field = reply.status === 400 || reply.status === 422 ? this.rejected(error) : undefined;
      if (!field) {
        throw error;
      }
      this.unsupported.add(field);
    }
  }

  private body(request: LlmRequest): Record<string, unknown> {
    const system = request.schema
      ? `${request.system}\n\n${schemaInstructions(request.schema)}`
      : request.system;
    const tokens = this.unsupported.has('max_tokens') ? 'max_completion_tokens' : 'max_tokens';
    return {
      model: this.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: request.prompt },
      ],
      [tokens]: request.maxTokens,
      ...(request.schema &&
        !this.unsupported.has('response_format') && {
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'reply', schema: request.schema, strict: true },
          },
        }),
    };
  }

  /** Which field a 400 complains about, if it is one we can leave out or swap. */
  private rejected(error: LlmError): AdaptableField | undefined {
    const message = error.message.toLowerCase();
    if (
      !this.unsupported.has('max_tokens') &&
      message.includes('max_tokens') &&
      message.includes('max_completion_tokens')
    ) {
      return 'max_tokens';
    }
    if (
      !this.unsupported.has('response_format') &&
      (message.includes('response_format') || message.includes('json_schema'))
    ) {
      return 'response_format';
    }
    return undefined;
  }

  private async post(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; status: number; headers: Headers; text: string }> {
    if (signal?.aborted) {
      throw new LlmError('cancelled', 'The request was cancelled.');
    }
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    try {
      const response = await this.fetch(this.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.options.apiKey && { authorization: `Bearer ${this.options.apiKey}` }),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      return { ok: response.ok, status: response.status, headers: response.headers, text };
    } catch (error) {
      if (signal?.aborted) {
        throw new LlmError('cancelled', 'The request was cancelled.', { cause: error });
      }
      if (timedOut) {
        throw new LlmError('timeout', 'The model took too long to answer.', { cause: error });
      }
      throw networkError(this.label, error, this.options.baseUrl);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private read(text: string, wantsJson: boolean): LlmResponse {
    const data = parseJson(text) as ChatCompletion | undefined;
    const choice = data?.choices?.[0];
    if (!choice) {
      throw new LlmError(
        'bad_request',
        `${this.label} did not answer like an OpenAI-compatible API. Check the address in taskMapper.llm.baseUrl.`,
      );
    }
    if (choice.message?.refusal || choice.finish_reason === 'content_filter') {
      throw new LlmError('refused', 'The model declined to answer this request.');
    }
    if (choice.finish_reason === 'length') {
      throw new LlmError('truncated', 'The reply was cut off before it finished.');
    }
    let reply = messageText(choice.message?.content);
    if (wantsJson) {
      reply = stripCodeFence(reply);
    }
    if (reply.trim() === '') {
      throw new LlmError('empty', 'The model sent back an empty reply.');
    }
    return {
      text: reply,
      model: data?.model || this.model,
      usage: {
        inputTokens: data?.usage?.prompt_tokens ?? 0,
        outputTokens: data?.usage?.completion_tokens ?? 0,
      },
    };
  }

  private httpError(reply: { status: number; headers: Headers; text: string }): LlmError {
    const { status } = reply;
    const said = serverMessage(reply.text);
    const details = { status, retryAfterMs: retryAfterMs(reply.headers) };
    const suffix = said ? `: ${said}` : '';
    if (status === 401) {
      return new LlmError('auth', `${this.label} refused the API key. Set a valid key.`, details);
    }
    if (status === 403) {
      return new LlmError('auth', `${this.label} did not allow this request${suffix}`, details);
    }
    if (status === 404) {
      return new LlmError(
        'bad_request',
        `${this.label} could not find the model "${this.model}" or the address ${this.options.baseUrl}${suffix}`,
        details,
      );
    }
    if (status === 408) {
      return new LlmError('timeout', 'The model took too long to answer.', details);
    }
    if (status === 429) {
      return new LlmError('rate_limit', `Too many requests to ${this.label}${suffix}`, details);
    }
    if (status === 503 || status === 529) {
      return new LlmError('overloaded', `${this.label} is busy. Try again soon.`, details);
    }
    if (status >= 500) {
      return new LlmError('server', `${this.label} had an error (${status})${suffix}`, details);
    }
    return new LlmError(
      'bad_request',
      `${this.label} rejected the request (${status})${suffix}`,
      details,
    );
  }
}

/** The parts of a chat completion we read. Services differ, so everything is optional. */
interface ChatCompletion {
  model?: string;
  choices?: {
    finish_reason?: string | null;
    message?: { content?: unknown; refusal?: string | null };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** Spelled out in the instructions too, for services that ignore `response_format`. */
function schemaInstructions(schema: JsonSchema): string {
  return `Answer with one JSON object only, with no other text, following this JSON Schema:\n${JSON.stringify(schema)}`;
}

/** Content is usually a string; some services send a list of text parts. */
function messageText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) =>
        part && typeof part === 'object' && 'text' in part && typeof part.text === 'string'
          ? part.text
          : '',
      )
      .join('');
  }
  return '';
}

/** Removes a ```json fence some models wrap JSON in. */
export function stripCodeFence(text: string): string {
  const match = /^\s*```[a-zA-Z]*\s*\n([\s\S]*?)\n?```\s*$/.exec(text);
  return match ? match[1] : text;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The error text in a service's error body, whichever shape it uses. */
function serverMessage(text: string): string | undefined {
  const body = parseJson(text) as
    | { error?: { message?: unknown } | string; message?: unknown }
    | { error?: { message?: unknown } }[]
    | undefined;
  // Gemini wraps the error in a one-item array.
  const first = Array.isArray(body) ? body[0] : body;
  const error = first?.error;
  const message =
    typeof error === 'string'
      ? error
      : typeof error?.message === 'string'
        ? error.message
        : first && 'message' in first && typeof first.message === 'string'
          ? first.message
          : undefined;
  const fallback = text.trim().slice(0, 200);
  return message ?? (fallback || undefined);
}

/** Seconds (or an HTTP date) in a `retry-after` header, as milliseconds. */
function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get('retry-after');
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000);
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function networkError(label: string, cause: unknown, baseUrl?: string): LlmError {
  const local = baseUrl !== undefined && isLocalUrl(baseUrl);
  const hint = local ? ' Is it running?' : ' Check your connection.';
  return new LlmError(
    'network',
    `Could not reach ${label}${baseUrl ? ` at ${baseUrl}` : ''}.${hint}`,
    {
      cause,
    },
  );
}

/** Waits, unless the caller cancels first. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LlmError('cancelled', 'The request was cancelled.'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LlmError('cancelled', 'The request was cancelled.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
