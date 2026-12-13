import * as vscode from 'vscode';
import { resolveLlmSettings, saveLlmSettings } from '../settings';
import type { LlmSettings, ResolvedLlmSettings } from '../settings';
import { askForApiKey } from './apiKeys';
import type { ApiKeyStore, AskForText } from './apiKeys';
import { AI_SERVICES, apiKeyId, checkBaseUrl, findService, needsApiKey } from './services';
import type { AiService } from './services';

/** The boxes the setup shows; VS Code's own in the extension, stubs in tests. */
export interface SetupUi {
  pick<T extends vscode.QuickPickItem>(
    items: readonly T[],
    options: vscode.QuickPickOptions,
  ): Thenable<T | undefined>;
  ask: AskForText;
}

export const VSCODE_SETUP_UI: SetupUi = {
  pick: (items, options) => vscode.window.showQuickPick(items, options),
  ask: (options) => vscode.window.showInputBox(options),
};

export interface SetupOptions {
  ui?: SetupUi;
  /** What is set now, so the boxes can start from it. */
  current?: LlmSettings;
  /** Where the choice is written; the user's settings by default. */
  save?: (settings: ResolvedLlmSettings) => Thenable<void> | Promise<void>;
}

const OTHER_MODEL = 'Other model…';

/**
 * Walks the user through choosing an AI service, then a model, then pasting
 * the service's API key. Nothing is pre-chosen. The service and model are
 * saved once both are picked; the key goes to the OS keychain.
 *
 * Resolves to the saved settings, or undefined if the user closed a box
 * before picking a model (nothing is saved then). Closing the key box keeps
 * the service and model; the key is asked for again next time.
 */
export async function runAiSetup(
  keys: ApiKeyStore,
  options: SetupOptions = {},
): Promise<ResolvedLlmSettings | undefined> {
  const ui = options.ui ?? VSCODE_SETUP_UI;
  const current = options.current ? resolveLlmSettings(options.current) : undefined;
  const currentService = current ? findService(current) : undefined;

  // 1. Service
  const picked = await ui.pick(
    AI_SERVICES.map((service) => ({
      label: service.label,
      description: service.id === currentService?.id ? '(current)' : undefined,
      detail: service.detail,
      service,
    })),
    {
      title: 'Task Mapper: Which AI service? (1/3)',
      placeHolder:
        'Task Mapper sends task text, file paths and symbol names to it, never file contents',
      ignoreFocusOut: true,
      matchOnDetail: true,
    },
  );
  if (!picked) {
    return undefined;
  }
  const service = picked.service;
  const sameService = service.id === currentService?.id;

  let baseUrl = service.baseUrl;
  if (service.provider === 'openai-compatible' && !baseUrl) {
    const typed = await ui.ask({
      title: 'Task Mapper: Service address (1/3)',
      prompt:
        'The address of the OpenAI-compatible API, up to but not including /chat/completions.',
      placeHolder: 'https://api.example.com/v1',
      value: sameService && current?.provider === 'openai-compatible' ? current.baseUrl : undefined,
      ignoreFocusOut: true,
      validateInput: checkBaseUrl,
    });
    if (typed === undefined) {
      return undefined;
    }
    baseUrl = typed.trim().replace(/\/+$/, '');
  }

  // 2. Model
  const model = await chooseModel(ui, service, sameService ? current?.model : undefined);
  if (!model) {
    return undefined;
  }
  const settings: ResolvedLlmSettings =
    service.provider === 'anthropic'
      ? { provider: 'anthropic', model }
      : { provider: 'openai-compatible', model, baseUrl: baseUrl ?? '' };
  await (options.save ?? saveLlmSettings)(settings);

  // 3. Key (skipped for local services, and when this service's key is already saved)
  if (needsApiKey(settings) && !(await keys.has(apiKeyId(settings)))) {
    await askForApiKey(keys, settings, ui.ask, `Task Mapper: ${service.label} API key (3/3)`);
  }
  return settings;
}

async function chooseModel(
  ui: SetupUi,
  service: AiService,
  currentModel: string | undefined,
): Promise<string | undefined> {
  const title = 'Task Mapper: Which model? (2/3)';
  if (service.models) {
    const picked = await ui.pick(
      [
        ...service.models.map((model) => ({
          label: model.label,
          description: model.id === currentModel ? `${model.id} (current)` : model.id,
          detail: model.detail,
          id: model.id,
        })),
        { label: OTHER_MODEL, detail: 'Type a model name yourself', id: '' },
      ],
      {
        title,
        placeHolder: 'Prices are per million tokens, in / out. Pick based on cost and quality.',
        ignoreFocusOut: true,
      },
    );
    if (!picked) {
      return undefined;
    }
    if (picked.id) {
      return picked.id;
    }
  }
  const where = service.modelsUrl ? ` Model names are listed at ${service.modelsUrl}` : '';
  const typed = await ui.ask({
    title,
    prompt: `The model name exactly as ${service.label} spells it.${where}`,
    value: currentModel,
    ignoreFocusOut: true,
    validateInput: checkModelName,
  });
  return typed?.trim() || undefined;
}

/** Problem with a typed model name, or undefined if it looks usable. */
export function checkModelName(value: string): string | undefined {
  const name = value.trim();
  if (name === '') {
    return 'Type a model name.';
  }
  if (/\s/.test(name)) {
    return 'A model name has no spaces.';
  }
  return undefined;
}
