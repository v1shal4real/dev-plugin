import type * as vscode from 'vscode';
import { getLlmSettings, resolveLlmSettings } from '../settings';
import type { LlmSettings, ResolvedLlmSettings } from '../settings';
import { AnthropicProvider } from './anthropicProvider';
import { askForApiKey } from './apiKeys';
import type { ApiKeyStore } from './apiKeys';
import { LlmError } from './llmProvider';
import type { LlmProvider, LlmRequest, LlmResponse } from './llmProvider';
import { OpenAiCompatibleProvider } from './openAiCompatibleProvider';
import {
  MAPPING_RESPONSE_SCHEMA,
  PROGRESS_RESPONSE_SCHEMA,
  RECHECK_RESPONSE_SCHEMA,
} from './schemas';
import { apiKeyId, needsApiKey, serviceLabel } from './services';
import { runAiSetup } from './setup';

/** What a caller sends: instructions plus the question. Built by the prompt builders. */
export interface LlmPrompt {
  system: string;
  prompt: string;
}

export interface SendOptions {
  signal?: AbortSignal;
  /** Quick retries inside the provider; pass 0 when you retry yourself. */
  retries?: number;
}

/** Builds the provider for the chosen service. Add a case per new kind of API. */
export function createProvider(
  settings: ResolvedLlmSettings,
  apiKey: string | undefined,
): LlmProvider {
  switch (settings.provider) {
    case 'anthropic':
      return new AnthropicProvider({ apiKey: apiKey ?? '', model: settings.model });
    case 'openai-compatible':
      return new OpenAiCompatibleProvider({
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey,
        label: serviceLabel(settings),
      });
  }
}

export interface LlmClientOptions {
  readSettings?: () => LlmSettings;
  createProvider?: (settings: ResolvedLlmSettings, apiKey: string | undefined) => LlmProvider;
  /** Asks the user for a missing key and saves it. Resolves to undefined if they dismiss it. */
  askForKey?: (settings: ResolvedLlmSettings) => Promise<string | undefined>;
  /** Lets the user choose service, model and key. Resolves to undefined if they stop. */
  runSetup?: (current: LlmSettings) => Promise<ResolvedLlmSettings | undefined>;
}

/** Output budgets per request type, in tokens. */
const MAX_TOKENS = {
  mapping: 16000,
  recheck: 4000,
  suggestion: 16000,
  progress: 4000,
  check: 64,
} as const;

/**
 * The one way the extension sends requests to an LLM. Picks the service and
 * model from the settings (walking the user through choosing them the first
 * time), reads the API key from SecretStorage, and offers one method per kind
 * of request.
 * Every method rejects with an `LlmError`.
 */
export class LlmClient implements vscode.Disposable {
  private readonly readSettings: () => LlmSettings;
  private readonly makeProvider: (
    settings: ResolvedLlmSettings,
    apiKey: string | undefined,
  ) => LlmProvider;
  private readonly askForKey: (settings: ResolvedLlmSettings) => Promise<string | undefined>;
  private readonly runSetup: (current: LlmSettings) => Promise<ResolvedLlmSettings | undefined>;
  private cached?: { provider: LlmProvider; signature: string };
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly keys: ApiKeyStore,
    options: LlmClientOptions = {},
  ) {
    this.readSettings = options.readSettings ?? getLlmSettings;
    this.makeProvider = options.createProvider ?? createProvider;
    this.askForKey = options.askForKey ?? ((settings) => askForApiKey(keys, settings));
    this.runSetup = options.runSetup ?? ((current) => runAiSetup(keys, { current }));
    // A new or removed key must not reuse a provider built with the old one.
    this.subscription = keys.onDidChange(() => (this.cached = undefined));
  }

  /**
   * The provider to send to, built from the current settings and stored key.
   * With `ask` (the default), a missing service or model starts the setup and
   * a missing key is asked for; otherwise, or if the user stops, rejects with
   * `not_configured` or `no_api_key`.
   */
  async getProvider(ask = true): Promise<LlmProvider> {
    const current = this.readSettings();
    let settings = resolveLlmSettings(current);
    // The setup already asks for the key, so don't ask twice in a row.
    let mayAskForKey = ask;
    if (!settings && ask) {
      settings = await this.runSetup(current);
      mayAskForKey = false;
    }
    if (!settings) {
      throw new LlmError(
        'not_configured',
        'No AI service chosen. Run "Task Mapper: Choose AI Service" to pick one.',
      );
    }
    let key: string | undefined;
    if (needsApiKey(settings)) {
      key = await this.keys.get(apiKeyId(settings));
      if (!key && mayAskForKey) {
        key = await this.askForKey(settings);
      }
      if (!key) {
        throw new LlmError(
          'no_api_key',
          'No API key set. Run "Task Mapper: Set API Key" to add one.',
        );
      }
    }
    const signature = JSON.stringify([
      settings.provider,
      settings.model,
      settings.provider === 'openai-compatible' ? settings.baseUrl : '',
      key ?? '',
    ]);
    if (this.cached?.signature !== signature) {
      this.cached = { provider: this.makeProvider(settings, key), signature };
    }
    return this.cached.provider;
  }

  /** Asks which files, symbols and lines a batch of tasks touch. Replies with JSON (Appendix B). */
  sendMappingRequest(prompt: LlmPrompt, options: SendOptions = {}): Promise<LlmResponse> {
    return this.send(
      {
        ...prompt,
        schema: MAPPING_RESPONSE_SCHEMA,
        maxTokens: MAX_TOKENS.mapping,
        effort: 'medium',
        retries: options.retries,
      },
      options.signal,
    );
  }

  /**
   * Asks the model to look again at the parts of a mapping reply that failed
   * the index checks: discard, fix or turn into new code (see `buildRecheckPrompt`).
   */
  sendRecheckRequest(prompt: LlmPrompt, options: SendOptions = {}): Promise<LlmResponse> {
    return this.send(
      {
        ...prompt,
        schema: RECHECK_RESPONSE_SCHEMA,
        maxTokens: MAX_TOKENS.recheck,
        effort: 'medium',
        retries: options.retries,
      },
      options.signal,
    );
  }

  /** Asks for a suggested change to one chunk. Replies with the patch as plain text. */
  sendSuggestionRequest(prompt: LlmPrompt, options: SendOptions = {}): Promise<LlmResponse> {
    return this.send(
      { ...prompt, maxTokens: MAX_TOKENS.suggestion, effort: 'high', retries: options.retries },
      options.signal,
    );
  }

  /** Asks how far a task has got, from its changed symbols. Replies with JSON (Appendix B). */
  sendProgressRequest(prompt: LlmPrompt, options: SendOptions = {}): Promise<LlmResponse> {
    return this.send(
      {
        ...prompt,
        schema: PROGRESS_RESPONSE_SCHEMA,
        maxTokens: MAX_TOKENS.progress,
        effort: 'medium',
        retries: options.retries,
      },
      options.signal,
    );
  }

  /** A tiny request that proves the key, model and network all work. */
  checkConnection(signal?: AbortSignal): Promise<LlmResponse> {
    return this.send(
      {
        system: 'You are checking that an API connection works.',
        prompt: 'Reply with the single word OK.',
        maxTokens: MAX_TOKENS.check,
        effort: 'low',
        retries: 0,
      },
      signal,
    );
  }

  private async send(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    if (signal?.aborted) {
      throw new LlmError('cancelled', 'The request was cancelled.');
    }
    const provider = await this.getProvider();
    try {
      return await provider.complete(request, signal);
    } catch (error) {
      if (error instanceof LlmError) {
        throw error;
      }
      throw new LlmError('network', `The request failed: ${String(error)}`, { cause: error });
    }
  }

  dispose(): void {
    this.subscription.dispose();
  }
}

/** An AbortSignal that fires when a VS Code cancellation token does. */
export function abortSignalFor(token: vscode.CancellationToken): {
  signal: AbortSignal;
  dispose(): void;
} {
  const controller = new AbortController();
  if (token.isCancellationRequested) {
    controller.abort();
  }
  const listener = token.onCancellationRequested(() => controller.abort());
  return { signal: controller.signal, dispose: () => listener.dispose() };
}
