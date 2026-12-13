/**
 * The AI services a user can pick from, and the small rules that follow from
 * the choice: what to call it, whether it needs an API key, and under which
 * name that key is stored. No vscode imports.
 */
import type { LlmProviderId } from './llmProvider';

/** A suggested model for the model picker. Users can always type another name. */
export interface ModelChoice {
  id: string;
  label: string;
  detail: string;
}

export interface AiService {
  /** Stable id, only used inside the picker. */
  id: string;
  label: string;
  /** One line shown under the label in the picker. */
  detail: string;
  provider: LlmProviderId;
  /**
   * Address of an OpenAI-compatible service. Undefined for Anthropic, and for
   * "another service", where the user types it.
   */
  baseUrl?: string;
  /** Where to create an API key. */
  keysUrl?: string;
  /** Where to look up model names. */
  modelsUrl?: string;
  /** Models offered in a list. Services without one get a text box. */
  models?: readonly ModelChoice[];
}

/** Claude models offered for Anthropic. Prices are per million tokens, in / out. */
const CLAUDE_MODELS: readonly ModelChoice[] = [
  {
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    detail: 'Most capable, slowest and priciest ($8 / $40)',
  },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', detail: 'Very capable ($4 / $20)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', detail: 'Fast and capable ($2 / $10)' },
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    detail: 'Fastest and cheapest ($0.10 / $0.50)',
  },
];

export const CUSTOM_SERVICE_ID = 'custom';

/** Every service the picker offers, in order. */
export const AI_SERVICES: readonly AiService[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    detail: 'Claude models through the Anthropic API',
    provider: 'anthropic',
    keysUrl: 'https://platform.claude.com/settings/keys',
    modelsUrl: 'https://platform.claude.com/docs/en/about-claude/models/overview',
    models: CLAUDE_MODELS,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    detail: 'GPT models through the OpenAI API',
    provider: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    keysUrl: 'https://platform.openai.com/api-keys',
    modelsUrl: 'https://platform.openai.com/docs/models',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    detail: "Gemini models through Google's OpenAI-compatible API",
    provider: 'openai-compatible',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keysUrl: 'https://aistudio.google.com/apikey',
    modelsUrl: 'https://ai.google.dev/gemini-api/docs/models',
  },
  {
    id: 'mistral',
    label: 'Mistral',
    detail: 'Mistral models through the Mistral API',
    provider: 'openai-compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    keysUrl: 'https://console.mistral.ai/api-keys',
    modelsUrl: 'https://docs.mistral.ai/getting-started/models/',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    detail: 'DeepSeek models through the DeepSeek API',
    provider: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com',
    keysUrl: 'https://platform.deepseek.com/api_keys',
    modelsUrl: 'https://api-docs.deepseek.com/quick_start/pricing',
  },
  {
    id: 'groq',
    label: 'Groq',
    detail: 'Open models on Groq',
    provider: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    keysUrl: 'https://console.groq.com/keys',
    modelsUrl: 'https://console.groq.com/docs/models',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    detail: 'Many providers behind one key',
    provider: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    keysUrl: 'https://openrouter.ai/settings/keys',
    modelsUrl: 'https://openrouter.ai/models',
  },
  {
    id: 'ollama',
    label: 'Ollama (on this computer)',
    detail: 'Models running locally. Free, no key, nothing leaves the machine',
    provider: 'openai-compatible',
    baseUrl: 'http://localhost:11434/v1',
    modelsUrl: 'https://ollama.com/library',
  },
  {
    id: CUSTOM_SERVICE_ID,
    label: 'Another OpenAI-compatible service…',
    detail: 'Type its address, e.g. a company proxy or LM Studio',
    provider: 'openai-compatible',
  },
];

/** What decides where requests go and which key they use. */
export interface AiTarget {
  provider: LlmProviderId;
  /** Only for `openai-compatible`. */
  baseUrl?: string;
}

/** The catalog entry for a target, or the "another service" entry for an unknown address. */
export function findService(target: AiTarget): AiService {
  if (target.provider === 'anthropic') {
    return AI_SERVICES[0];
  }
  const baseUrl = normalizeBaseUrl(target.baseUrl ?? '');
  return (
    AI_SERVICES.find((s) => s.provider === target.provider && s.baseUrl === baseUrl) ??
    AI_SERVICES[AI_SERVICES.length - 1]
  );
}

/** How to name the target to the user: the service's name, or the host of a custom address. */
export function serviceLabel(target: AiTarget): string {
  const service = findService(target);
  if (service.id !== CUSTOM_SERVICE_ID) {
    return service.label;
  }
  try {
    return new URL(target.baseUrl ?? '').host || 'the AI service';
  } catch {
    return 'the AI service';
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True for an address on this computer, where no key is needed and plain http is fine. */
export function isLocalUrl(url: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Why a typed service address can't be used, or undefined if it can. */
export function checkBaseUrl(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return 'Type a full address, e.g. https://api.example.com/v1';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return 'The address must start with https://';
  }
  if (url.protocol === 'http:' && !isLocalUrl(url.href)) {
    return 'Use https:// so the API key is not sent in the clear (http:// is fine only for localhost).';
  }
  return undefined;
}

/** The address without a trailing slash, or undefined if it can't be used. */
export function normalizeBaseUrl(text: string): string | undefined {
  if (checkBaseUrl(text) !== undefined) {
    return undefined;
  }
  return text.trim().replace(/\/+$/, '');
}

/** Local services (e.g. Ollama) need no key; everything else does. */
export function needsApiKey(target: AiTarget): boolean {
  return target.provider === 'anthropic' || !isLocalUrl(target.baseUrl ?? '');
}

/**
 * The name a target's key is stored under. One key per Anthropic account, and
 * one per OpenAI-compatible address, so an OpenAI key is never sent to Groq.
 */
export function apiKeyId(target: AiTarget): string {
  if (target.provider === 'anthropic') {
    return 'anthropic';
  }
  const baseUrl = normalizeBaseUrl(target.baseUrl ?? '') ?? target.baseUrl ?? '';
  try {
    return `openai-compatible@${new URL(baseUrl).host}`;
  } catch {
    return `openai-compatible@${baseUrl}`;
  }
}
