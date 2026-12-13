import * as vscode from 'vscode';
import {
  LlmError,
  abortSignalFor,
  apiKeyId,
  askForApiKey,
  needsApiKey,
  runAiSetup,
  serviceLabel,
} from '../ai';
import type { ApiKeyStore, LlmClient, SetupUi } from '../ai';
import { COMMAND_IDS } from '../constants';
import { getLogger } from '../logger';
import { getLlmSettings, resolveLlmSettings } from '../settings';

/**
 * Lets the user choose the AI service, then the model, then paste the key.
 * Resolves to true if a service and model were saved.
 */
export async function chooseAiService(keys: ApiKeyStore, ui?: SetupUi): Promise<boolean> {
  const settings = await runAiSetup(keys, { ui, current: getLlmSettings() });
  if (!settings) {
    return false;
  }
  const label = serviceLabel(settings);
  getLogger().info(`AI service set to ${label}, model ${settings.model}.`);
  void vscode.window.showInformationMessage(
    `Task Mapper will use ${settings.model} on ${label}. Run "Check AI Connection" to test it.`,
  );
  return true;
}

/**
 * Asks for the API key of the chosen service and saves it in SecretStorage.
 * With no service chosen yet, runs the full setup instead.
 * Resolves to true if a key was saved.
 */
export async function setApiKey(keys: ApiKeyStore, ui?: SetupUi): Promise<boolean> {
  const settings = resolveLlmSettings(getLlmSettings());
  if (!settings) {
    return chooseAiService(keys, ui);
  }
  const label = serviceLabel(settings);
  if (!needsApiKey(settings)) {
    void vscode.window.showInformationMessage(
      `Task Mapper: ${label} runs on this computer and needs no API key.`,
    );
    return false;
  }
  const key = await askForApiKey(keys, settings, ui?.ask);
  if (!key) {
    return false;
  }
  getLogger().info(`${label} API key saved.`);
  void vscode.window.showInformationMessage(`Task Mapper: ${label} API key saved.`);
  return true;
}

/** Removes the chosen service's stored API key. Resolves to true if there was one. */
export async function clearApiKey(keys: ApiKeyStore): Promise<boolean> {
  const settings = resolveLlmSettings(getLlmSettings());
  if (!settings || !needsApiKey(settings)) {
    void vscode.window.showInformationMessage('Task Mapper: No API key is stored.');
    return false;
  }
  const label = serviceLabel(settings);
  const id = apiKeyId(settings);
  if (!(await keys.has(id))) {
    void vscode.window.showInformationMessage(`Task Mapper: No ${label} API key is stored.`);
    return false;
  }
  await keys.delete(id);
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
    const fixes: Record<string, string> = {
      'Set API Key': COMMAND_IDS.setApiKey,
      'Choose AI Service': COMMAND_IDS.chooseAiService,
    };
    const offer =
      llmError?.kind === 'auth' || llmError?.kind === 'no_api_key'
        ? ['Set API Key']
        : llmError?.kind === 'not_configured' || llmError?.kind === 'bad_request'
          ? ['Choose AI Service']
          : [];
    void vscode.window.showErrorMessage(`Task Mapper: ${message}`, ...offer).then((choice) => {
      if (choice) {
        void vscode.commands.executeCommand(fixes[choice]);
      }
    });
    return false;
  }
}
