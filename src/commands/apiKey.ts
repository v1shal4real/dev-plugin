import * as vscode from 'vscode';
import { LlmError, PROVIDER_INFO, abortSignalFor, askForApiKey } from '../ai';
import type { ApiKeyStore, AskForText, LlmClient } from '../ai';
import { COMMAND_IDS } from '../constants';
import { getLogger } from '../logger';
import { getLlmSettings } from '../settings';

/**
 * Asks for the API key of the provider chosen in `taskMapper.llm.provider` and
 * saves it in SecretStorage. Resolves to true if a key was saved.
 */
export async function setApiKey(keys: ApiKeyStore, ask?: AskForText): Promise<boolean> {
  const { provider } = getLlmSettings();
  const key = await askForApiKey(keys, provider, ask);
  if (!key) {
    return false;
  }
  getLogger().info(`${PROVIDER_INFO[provider].label} API key saved.`);
  void vscode.window.showInformationMessage(
    `Task Mapper: ${PROVIDER_INFO[provider].label} API key saved.`,
  );
  return true;
}

/** Removes the chosen provider's stored API key. Resolves to true if there was one. */
export async function clearApiKey(keys: ApiKeyStore): Promise<boolean> {
  const { provider } = getLlmSettings();
  const { label } = PROVIDER_INFO[provider];
  if (!(await keys.has(provider))) {
    void vscode.window.showInformationMessage(`Task Mapper: No ${label} API key is stored.`);
    return false;
  }
  await keys.delete(provider);
  getLogger().info(`${label} API key removed.`);
  void vscode.window.showInformationMessage(`Task Mapper: ${label} API key removed.`);
  return true;
}

/**
 * Sends one tiny request to prove the key, model and network work, and says
 * which model answered. Sends no code or task data.
 * Resolves to true if the model answered.
 */
export async function checkAiConnection(llm: LlmClient): Promise<boolean> {
  const log = getLogger();
  try {
    const response = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Task Mapper: Checking the AI connection…',
        cancellable: true,
      },
      async (_progress, token) => {
        const abort = abortSignalFor(token);
        try {
          return await llm.checkConnection(abort.signal);
        } finally {
          abort.dispose();
        }
      },
    );
    log.info(
      `AI connection works: ${response.model} answered (${response.usage.inputTokens} tokens in, ${response.usage.outputTokens} out).`,
    );
    void vscode.window.showInformationMessage(
      `Task Mapper: AI connection works (${response.model}).`,
    );
    return true;
  } catch (error) {
    const llmError = error instanceof LlmError ? error : undefined;
    if (llmError?.kind === 'cancelled') {
      return false;
    }
    const message = llmError?.message ?? String(error);
    log.warn(`AI connection check failed (${llmError?.kind ?? 'unknown'}): ${message}`);
    const fix = llmError?.kind === 'auth' || llmError?.kind === 'no_api_key';
    void vscode.window
      .showErrorMessage(`Task Mapper: ${message}`, ...(fix ? ['Set API Key'] : []))
      .then((choice) => {
        if (choice === 'Set API Key') {
          void vscode.commands.executeCommand(COMMAND_IDS.setApiKey);
        }
      });
    return false;
  }
}
