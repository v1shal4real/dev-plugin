/**
 * The contract every LLM provider meets. The rest of the extension talks to
 * this interface (through `LlmClient`), never to a vendor API, so providers
 * can be added without touching the mapper. No vscode imports.
 */

/**
 * Kinds of API Task Mapper can talk to: Anthropic's own, and the OpenAI-style
 * chat completions API that OpenAI, Gemini, Mistral, Groq, Ollama and others
 * offer. Add an id here when a new kind lands.
 */
export const LLM_PROVIDER_IDS = ['anthropic', 'openai-compatible'] as const;

export type LlmProviderId = (typeof LLM_PROVIDER_IDS)[number];

export function isLlmProviderId(value: unknown): value is LlmProviderId {
  return typeof value === 'string' && (LLM_PROVIDER_IDS as readonly string[]).includes(value);
}

/** How hard the model should think. Lower is faster and cheaper. */
export type LlmEffort = 'low' | 'medium' | 'high';

/** A JSON Schema the response must follow (structured output). */
export type JsonSchema = Record<string, unknown>;

/** One request to the model. Holds text only: callers decide what goes in it. */
export interface LlmRequest {
  /** Instructions: who the model is and what shape to answer in. */
  system: string;
  /** The question itself: tasks, file paths, symbols. Never file contents. */
  prompt: string;
  /** When set, the reply is JSON that follows this schema. */
  schema?: JsonSchema;
  /** Upper limit on the reply's length, in tokens. */
  maxTokens: number;
  effort?: LlmEffort;
  /**
   * Quick retries the provider makes itself on rate limits and dropped
   * connections. Callers with their own retry loop (batch mapping) pass 0.
   */
  retries?: number;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResponse {
  /** The reply text; JSON when the request had a schema. */
  text: string;
  /** The model that actually answered (can differ from the one asked for after a fallback). */
  model: string;
  usage: LlmUsage;
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  /** The model name sent with each request. */
  readonly model: string;
  /** Sends one request. Rejects with an `LlmError`. */
  complete(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse>;
}

/**
 * Why a request failed, in terms the caller can act on:
 * - `not_configured`: no AI service or model chosen yet, or the user stopped the setup.
 * - `no_api_key`: no key stored, or the user dismissed the prompt.
 * - `auth`: the key was refused (wrong, revoked or without access to the model).
 * - `rate_limit`, `overloaded`, `server`, `network`, `timeout`: worth retrying later.
 * - `bad_request`: the request itself is wrong (e.g. too long for the model, or an unknown model name).
 * - `refused`: the model declined to answer.
 * - `truncated`: the reply hit `maxTokens` before it finished.
 * - `empty`: the reply had no text.
 * - `cancelled`: the caller aborted.
 */
export type LlmErrorKind =
  | 'not_configured'
  | 'no_api_key'
  | 'auth'
  | 'rate_limit'
  | 'overloaded'
  | 'server'
  | 'network'
  | 'timeout'
  | 'bad_request'
  | 'refused'
  | 'truncated'
  | 'empty'
  | 'cancelled';

const RETRYABLE: ReadonlySet<LlmErrorKind> = new Set([
  'rate_limit',
  'overloaded',
  'server',
  'network',
  'timeout',
]);

export class LlmError extends Error {
  /** True when the same request may succeed if sent again later. */
  readonly retryable: boolean;

  constructor(
    readonly kind: LlmErrorKind,
    message: string,
    readonly details: { status?: number; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(message, { cause: details.cause });
    this.name = 'LlmError';
    this.retryable = RETRYABLE.has(kind);
  }

  /** How long the provider asked us to wait before retrying, if it said. */
  get retryAfterMs(): number | undefined {
    return this.details.retryAfterMs;
  }

  get status(): number | undefined {
    return this.details.status;
  }
}
