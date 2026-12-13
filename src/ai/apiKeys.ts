import * as vscode from 'vscode';
import { apiKeyId, findService, serviceLabel } from './services';
import type { AiTarget } from './services';

const PREFIX = 'taskMapper.apiKey.';

/** SecretStorage key for a key id from `apiKeyId` (e.g. `anthropic`). */
export function secretKey(id: string): string {
  return `${PREFIX}${id}`;
}

/**
 * LLM API keys, kept in VS Code's SecretStorage (the OS keychain), never in
 * settings.json or the repo. One key per service (see `apiKeyId`), shared by
 * all workspaces.
 */
export class ApiKeyStore {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  async get(id: string): Promise<string | undefined> {
    const key = (await this.secrets.get(secretKey(id)))?.trim();
    return key ? key : undefined;
  }

  async has(id: string): Promise<boolean> {
    return (await this.get(id)) !== undefined;
  }

  async set(id: string, key: string): Promise<void> {
    const trimmed = key.trim();
    if (trimmed === '') {
      throw new Error('An API key cannot be empty.');
    }
    await this.secrets.store(secretKey(id), trimmed);
  }

  async delete(id: string): Promise<void> {
    await this.secrets.delete(secretKey(id));
  }

  /** Fires with the key id when a key is added, changed or removed (also from another window). */
  onDidChange(listener: (id: string) => void): vscode.Disposable {
    return this.secrets.onDidChange((event) => {
      if (event.key.startsWith(PREFIX)) {
        listener(event.key.slice(PREFIX.length));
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
 * Asks the user for the API key of the chosen service and saves it.
 * Resolves to the key, or undefined if they dismissed the box.
 */
export async function askForApiKey(
  store: ApiKeyStore,
  target: AiTarget,
  ask: AskForText = (options) => vscode.window.showInputBox(options),
  title?: string,
): Promise<string | undefined> {
  const label = serviceLabel(target);
  const { keysUrl } = findService(target);
  const where = keysUrl ? ` (create one at ${keysUrl})` : '';
  const value = await ask({
    title: title ?? `Task Mapper: ${label} API key`,
    prompt: `Paste your ${label} API key${where}. It is kept in your OS keychain, not in settings.`,
    placeHolder: target.provider === 'anthropic' ? 'sk-ant-…' : undefined,
    password: true,
    ignoreFocusOut: true,
    validateInput: checkApiKey,
  });
  if (value === undefined || checkApiKey(value) !== undefined) {
    return undefined;
  }
  await store.set(apiKeyId(target), value);
  return value.trim();
}
