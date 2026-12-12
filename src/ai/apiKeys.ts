import * as vscode from 'vscode';
import type { LlmProviderId } from './llmProvider';

/** How each provider is named to the user, and where its keys come from. */
export const PROVIDER_INFO: Record<LlmProviderId, { label: string; keysUrl: string }> = {
  anthropic: { label: 'Anthropic', keysUrl: 'https://platform.claude.com/settings/keys' },
};

/** SecretStorage key for a provider's API key. */
export function secretKey(provider: LlmProviderId): string {
  return `taskMapper.apiKey.${provider}`;
}

/**
 * LLM API keys, kept in VS Code's SecretStorage (the OS keychain), never in
 * settings.json or the repo. One key per provider, shared by all workspaces.
 */
export class ApiKeyStore {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  async get(provider: LlmProviderId): Promise<string | undefined> {
    const key = (await this.secrets.get(secretKey(provider)))?.trim();
    return key ? key : undefined;
  }

  async has(provider: LlmProviderId): Promise<boolean> {
    return (await this.get(provider)) !== undefined;
  }

  async set(provider: LlmProviderId, key: string): Promise<void> {
    const trimmed = key.trim();
    if (trimmed === '') {
      throw new Error('An API key cannot be empty.');
    }
    await this.secrets.store(secretKey(provider), trimmed);
  }

  async delete(provider: LlmProviderId): Promise<void> {
    await this.secrets.delete(secretKey(provider));
  }

  /** Fires when a provider's key is added, changed or removed (also from another window). */
  onDidChange(listener: (provider: LlmProviderId) => void): vscode.Disposable {
    return this.secrets.onDidChange((event) => {
      const prefix = 'taskMapper.apiKey.';
      if (event.key.startsWith(prefix)) {
        listener(event.key.slice(prefix.length) as LlmProviderId);
      }
    });
  }
}

/** Asks for a string; `vscode.window.showInputBox` in the extension, a stub in tests. */
export type AskForText = (options: vscode.InputBoxOptions) => Thenable<string | undefined>;

/** Problem with a typed key, or undefined if it looks usable. */
export function checkApiKey(value: string): string | undefined {
  const key = value.trim();
  if (key === '') {
    return 'Paste your API key.';
  }
  if (/\s/.test(key)) {
    return 'An API key has no spaces.';
  }
  return undefined;
}

/**
 * Asks the user for a provider's API key and saves it.
 * Resolves to the key, or undefined if they dismissed the box.
 */
export async function askForApiKey(
  store: ApiKeyStore,
  provider: LlmProviderId,
  ask: AskForText = (options) => vscode.window.showInputBox(options),
): Promise<string | undefined> {
  const { label, keysUrl } = PROVIDER_INFO[provider];
  const value = await ask({
    title: `Task Mapper: ${label} API key`,
    prompt: `Paste your ${label} API key (create one at ${keysUrl}). It is kept in your OS keychain, not in settings.`,
    placeHolder: 'sk-ant-…',
    password: true,
    ignoreFocusOut: true,
    validateInput: checkApiKey,
  });
  if (value === undefined || checkApiKey(value) !== undefined) {
    return undefined;
  }
  await store.set(provider, value);
  return value.trim();
}
