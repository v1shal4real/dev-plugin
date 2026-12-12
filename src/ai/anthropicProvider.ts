import Anthropic from '@anthropic-ai/sdk';
import { LlmError } from './llmProvider';
import type { LlmProvider, LlmRequest, LlmResponse } from './llmProvider';

/** Used when `taskMapper.llm.model` is not set. */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

/**
 * Models that may decline a request on safety grounds. For these we ask the
 * API to re-run a declined request on another model by itself, so a false
 * alarm does not fail a whole batch.
 */
const MODELS_WITH_FALLBACK = new Set([
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
]);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** Mapping a batch can take a while when the model thinks; give it room. */
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_RETRIES = 2;

export interface AnthropicProviderOptions {
  apiKey: string;
  model?: string;
  /** For tests: replaces the network. */
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /** For tests and proxies. */
  baseURL?: string;
}

/** Talks to Claude through the official Anthropic SDK. */
export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic' as const;
  readonly model: string;
  private readonly client: Anthropic;

  constructor(options: AnthropicProviderOptions) {
    this.model = options.model?.trim() || DEFAULT_ANTHROPIC_MODEL;
    this.client = new Anthropic({
      apiKey: options.apiKey,
      fetch: options.fetch,
      baseURL: options.baseURL,
      timeout: REQUEST_TIMEOUT_MS,
      maxRetries: DEFAULT_RETRIES,
    });
  }

  async complete(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const fallback = MODELS_WITH_FALLBACK.has(this.model);
    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: request.maxTokens,
          system: request.system,
          messages: [{ role: 'user', content: request.prompt }],
          ...((request.effort || request.schema) && {
            output_config: {
              ...(request.effort && { effort: request.effort }),
              ...(request.schema && {
                format: { type: 'json_schema' as const, schema: request.schema },
              }),
            },
          }),
          ...(fallback && { betas: [FALLBACK_BETA], fallbacks: 'default' as const }),
        },
        { signal, maxRetries: request.retries ?? DEFAULT_RETRIES },
      );
    } catch (error) {
      throw toLlmError(error);
    }
    return readMessage(message);
  }
}

function readMessage(message: Anthropic.Beta.BetaMessage): LlmResponse {
  if (message.stop_reason === 'refusal') {
    throw new LlmError('refused', 'The model declined to answer this request.');
  }
  const text = message.content
    .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
  if (message.stop_reason === 'max_tokens') {
    throw new LlmError('truncated', 'The reply was cut off before it finished.');
  }
  if (text.trim() === '') {
    throw new LlmError('empty', 'The model sent back an empty reply.');
  }
  return {
    text,
    model: message.model,
    usage: {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
    },
  };
}

/** Seconds (or an HTTP date) in a `retry-after` header, as milliseconds. */
function retryAfterMs(headers: Headers | undefined): number | undefined {
  const value = headers?.get('retry-after');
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

/** Maps the SDK's error classes onto the provider-neutral `LlmError`. Most specific first. */
export function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) {
    return error;
  }
  const cause = error;
  if (error instanceof Anthropic.APIUserAbortError) {
    return new LlmError('cancelled', 'The request was cancelled.', { cause });
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new LlmError('timeout', 'The model took too long to answer.', { cause });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new LlmError('network', 'Could not reach the Anthropic API. Check your connection.', {
      cause,
    });
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return new LlmError('auth', 'The Anthropic API key was refused. Set a valid key.', {
      status: 401,
      cause,
    });
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new LlmError('auth', 'This API key is not allowed to use the chosen model.', {
      status: 403,
      cause,
    });
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new LlmError('rate_limit', 'Too many requests to the Anthropic API. Try again soon.', {
      status: 429,
      retryAfterMs: retryAfterMs(error.headers),
      cause,
    });
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status;
    const details = { status, retryAfterMs: retryAfterMs(error.headers), cause };
    if (status === 529) {
      return new LlmError('overloaded', 'The Anthropic API is busy. Try again soon.', details);
    }
    if (status !== undefined && status >= 500) {
      return new LlmError('server', `The Anthropic API had an error (${status}).`, details);
    }
    return new LlmError(
      'bad_request',
      `The Anthropic API rejected the request (${status ?? 'no status'}): ${error.message}`,
      details,
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return new LlmError('network', `The request failed: ${message}`, { cause });
}
