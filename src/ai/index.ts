/**
 * AI providers
 *
 * One provider interface (`LlmProvider`) with the Anthropic SDK behind it, the
 * `LlmClient` the rest of the extension sends requests through, and API keys
 * kept in SecretStorage. Only metadata leaves the laptop, never source code.
 */
export { AnthropicProvider, DEFAULT_ANTHROPIC_MODEL, toLlmError } from './anthropicProvider';
export type { AnthropicProviderOptions } from './anthropicProvider';
export { ApiKeyStore, PROVIDER_INFO, askForApiKey, checkApiKey, secretKey } from './apiKeys';
export type { AskForText } from './apiKeys';
export { LlmClient, abortSignalFor, createProvider } from './llmClient';
export type { LlmClientOptions, LlmPrompt, SendOptions } from './llmClient';
export { LLM_PROVIDER_IDS, LlmError, isLlmProviderId } from './llmProvider';
export type {
  JsonSchema,
  LlmEffort,
  LlmErrorKind,
  LlmProvider,
  LlmProviderId,
  LlmRequest,
  LlmResponse,
  LlmUsage,
} from './llmProvider';
export { MAPPING_RESPONSE_SCHEMA, PROGRESS_RESPONSE_SCHEMA } from './schemas';
