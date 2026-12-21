/**
 * Settings
 *
 * Typed access to the user's `taskMapper.*` VS Code settings.
 */
import * as vscode from 'vscode';
import { CONFIG_SECTION, SETTING_KEYS } from '../constants';
import { DEFAULT_ROLE, isRole } from '../models';
import type { Role } from '../models';
import { DEFAULT_CODE_SHARING, isCodeSharingMode, stricterMode } from '../ai/codeSharing';
import type { CodeSharingMode } from '../ai/codeSharing';
import { isLlmProviderId } from '../ai/llmProvider';
import { normalizeBaseUrl } from '../ai/services';
import type { LlmProviderId } from '../ai/llmProvider';

const ROLE_SETTING = `${CONFIG_SECTION}.${SETTING_KEYS.role}`;

/** The user's role. Falls back to developer if the setting is missing or invalid. */
export function getRole(): Role {
  const value = vscode.workspace.getConfiguration(CONFIG_SECTION).get<unknown>(SETTING_KEYS.role);
  return isRole(value) ? value : DEFAULT_ROLE;
}

export function isLeader(): boolean {
  return getRole() === 'leader';
}

/** Calls `listener` with the new role whenever the role setting changes. */
export function onDidChangeRole(listener: (role: Role) => void): vscode.Disposable {
  return vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration(ROLE_SETTING)) {
      listener(getRole());
    }
  });
}

/** Limits and extra excludes for indexing the workspace (`taskMapper.index.*`). */
export interface IndexSettings {
  /** Stop after this many files. */
  maxFiles: number;
  /** Skip files larger than this, in bytes. */
  maxFileSizeBytes: number;
  /** Extra `.gitignore`-style patterns to leave out. */
  exclude: string[];
}

export const DEFAULT_INDEX_SETTINGS: Readonly<IndexSettings> = {
  maxFiles: 5000,
  maxFileSizeBytes: 1024 * 1024,
  exclude: [],
};

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

/** The index settings, with defaults for missing or invalid values. */
export function getIndexSettings(): IndexSettings {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const exclude = config.get<unknown>(SETTING_KEYS.indexExclude);
  const sizeKB = positiveInteger(config.get<unknown>(SETTING_KEYS.indexMaxFileSizeKB), 0);
  return {
    maxFiles: positiveInteger(
      config.get<unknown>(SETTING_KEYS.indexMaxFiles),
      DEFAULT_INDEX_SETTINGS.maxFiles,
    ),
    maxFileSizeBytes: sizeKB ? sizeKB * 1024 : DEFAULT_INDEX_SETTINGS.maxFileSizeBytes,
    exclude: Array.isArray(exclude)
      ? exclude.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
      : [],
  };
}

/** Whether to add recent commit messages to the index (`taskMapper.index.gitContext`, default on). */
export function isGitContextEnabled(): boolean {
  return (
    vscode.workspace.getConfiguration(CONFIG_SECTION).get<unknown>(SETTING_KEYS.indexGitContext) !==
    false
  );
}

/** Whether to mark mapped lines in the editor (`taskMapper.editor.showMappedLines`, default on). */
export function isShowMappedLinesEnabled(): boolean {
  return (
    vscode.workspace
      .getConfiguration(CONFIG_SECTION)
      .get<unknown>(SETTING_KEYS.editorShowMappedLines) !== false
  );
}

/**
 * Which AI service and model to use (`taskMapper.llm.*`), exactly as set.
 * Nothing is chosen until the user picks it, so every field may be missing.
 */
export interface LlmSettings {
  provider?: LlmProviderId;
  model?: string;
  /** Address of an OpenAI-compatible service. */
  baseUrl?: string;
}

/** Settings complete enough to send a request with. */
export type ResolvedLlmSettings =
  | { provider: 'anthropic'; model: string }
  | { provider: 'openai-compatible'; model: string; baseUrl: string };

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** The LLM settings as the user set them. Unknown values count as not set. */
export function getLlmSettings(): LlmSettings {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const provider = config.get<unknown>(SETTING_KEYS.llmProvider);
  return {
    provider: isLlmProviderId(provider) ? provider : undefined,
    model: text(config.get<unknown>(SETTING_KEYS.llmModel)),
    baseUrl: text(config.get<unknown>(SETTING_KEYS.llmBaseUrl)),
  };
}

/** The settings if a service, a model and (for OpenAI-compatible) a usable address are all set. */
export function resolveLlmSettings(settings: LlmSettings): ResolvedLlmSettings | undefined {
  const model = text(settings.model);
  if (!model) {
    return undefined;
  }
  switch (settings.provider) {
    case 'anthropic':
      return { provider: 'anthropic', model };
    case 'openai-compatible': {
      const baseUrl = normalizeBaseUrl(settings.baseUrl ?? '');
      return baseUrl ? { provider: 'openai-compatible', model, baseUrl } : undefined;
    }
    default:
      return undefined;
  }
}

/** Saves the chosen service and model to the user's settings (all workspaces). */
export async function saveLlmSettings(settings: ResolvedLlmSettings): Promise<void> {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const target = vscode.ConfigurationTarget.Global;
  await config.update(SETTING_KEYS.llmProvider, settings.provider, target);
  await config.update(SETTING_KEYS.llmModel, settings.model, target);
  await config.update(
    SETTING_KEYS.llmBaseUrl,
    settings.provider === 'openai-compatible' ? settings.baseUrl : undefined,
    target,
  );
}

/**
 * Whether code may be sent to the AI service (`taskMapper.llm.codeSharing`,
 * default `onRequest`). The user's own setting decides; workspace and folder
 * settings can only make it stricter, so a team can turn sharing off in a
 * repo, but a cloned repo cannot turn it up to `always`.
 */
export function getCodeSharingMode(): CodeSharingMode {
  const inspected = vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .inspect<unknown>(SETTING_KEYS.llmCodeSharing);
  const user = isCodeSharingMode(inspected?.globalValue)
    ? inspected.globalValue
    : DEFAULT_CODE_SHARING;
  return [inspected?.workspaceValue, inspected?.workspaceFolderValue]
    .filter(isCodeSharingMode)
    .reduce<CodeSharingMode>(stricterMode, user);
}

/** Tasks per mapping request (`taskMapper.mapping.batchSize`, default 8, 1 to 20). */
export function getMappingBatchSize(): number {
  const value = vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<unknown>(SETTING_KEYS.mappingBatchSize);
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(20, Math.max(1, Math.floor(value)))
    : 8;
}
