/**
 * AI providers
 *
 * One provider interface (`LlmProvider`) with two kinds of API behind it
 * (Anthropic's, through its SDK, and any OpenAI-compatible service), the
 * `LlmClient` the rest of the extension sends requests through, the setup that
 * lets the user choose service, model and key, and API keys kept in
 * SecretStorage. Only metadata leaves the laptop, never source code.
 */
export { AnthropicProvider, toLlmError } from './anthropicProvider';
export type { AnthropicProviderOptions } from './anthropicProvider';
export { ApiKeyStore, askForApiKey, checkApiKey, secretKey } from './apiKeys';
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
export { OpenAiCompatibleProvider, stripCodeFence } from './openAiCompatibleProvider';
export type { OpenAiCompatibleProviderOptions } from './openAiCompatibleProvider';
export { MAPPING_RESPONSE_SCHEMA, PROGRESS_RESPONSE_SCHEMA } from './schemas';
export {
  AI_SERVICES,
  CUSTOM_SERVICE_ID,
  apiKeyId,
  checkBaseUrl,
  findService,
  isLocalUrl,
  needsApiKey,
  normalizeBaseUrl,
  serviceLabel,
} from './services';
export type { AiService, AiTarget, ModelChoice } from './services';
export { VSCODE_SETUP_UI, checkModelName, runAiSetup } from './setup';
export type { SetupOptions, SetupUi } from './setup';
