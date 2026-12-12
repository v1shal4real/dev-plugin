/**
 * Settings
 *
 * Typed access to the user's `taskMapper.*` VS Code settings.
 */
import * as vscode from 'vscode';
import { CONFIG_SECTION, SETTING_KEYS } from '../constants';
import { DEFAULT_ROLE, isRole } from '../models';
import type { Role } from '../models';
import { isLlmProviderId } from '../ai/llmProvider';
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

/** Which LLM to use for mapping, suggestions and progress (`taskMapper.llm.*`). */
export interface LlmSettings {
  provider: LlmProviderId;
  /** Model name, or undefined to use the provider's default. */
  model?: string;
}

export const DEFAULT_LLM_PROVIDER: LlmProviderId = 'anthropic';

/** The LLM settings, with the default provider for a missing or unknown value. */
export function getLlmSettings(): LlmSettings {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const provider = config.get<unknown>(SETTING_KEYS.llmProvider);
  const model = config.get<unknown>(SETTING_KEYS.llmModel);
  return {
    provider: isLlmProviderId(provider) ? provider : DEFAULT_LLM_PROVIDER,
    model: typeof model === 'string' && model.trim() !== '' ? model.trim() : undefined,
  };
}
