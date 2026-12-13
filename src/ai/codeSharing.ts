/**
 * Whether code may be sent to the AI service (`taskMapper.llm.codeSharing`).
 *
 * - `off`: only the outline (paths, symbol names, line numbers, one-line
 *   declarations, commit subjects) is sent, never code.
 * - `onRequest` (default): code is sent only after the user says yes, once or
 *   for this workspace, per service.
 * - `always`: code is sent without asking.
 *
 * A service on this computer (e.g. Ollama) counts as private: code never leaves
 * the machine, so it is sent without asking unless sharing is `off`. Secret
 * files are never read for sending, whatever the setting (see `readSources`).
 */
import * as vscode from 'vscode';
import { apiKeyId, isLocalUrl, serviceLabel } from './services';
import type { AiTarget } from './services';

export const CODE_SHARING_MODES = ['off', 'onRequest', 'always'] as const;

export type CodeSharingMode = (typeof CODE_SHARING_MODES)[number];

export const DEFAULT_CODE_SHARING: CodeSharingMode = 'onRequest';

export function isCodeSharingMode(value: unknown): value is CodeSharingMode {
  return typeof value === 'string' && (CODE_SHARING_MODES as readonly string[]).includes(value);
}

/** The mode that shares less code. */
export function stricterMode(a: CodeSharingMode, b: CodeSharingMode): CodeSharingMode {
  return CODE_SHARING_MODES.indexOf(a) <= CODE_SHARING_MODES.indexOf(b) ? a : b;
}

const CONSENT_KEY = 'taskMapper.codeSharing.allowedServices';

/**
 * The services the user allowed to receive code "always for this workspace".
 * Kept in workspace state, so each workspace is asked separately, and per
 * service, so a yes for Anthropic is not a yes for OpenAI.
 */
export class CodeSharingConsent {
  constructor(private readonly state: vscode.Memento) {}

  isAllowed(target: AiTarget): boolean {
    return this.allowed().includes(apiKeyId(target));
  }

  async allow(target: AiTarget): Promise<void> {
    const id = apiKeyId(target);
    if (!this.allowed().includes(id)) {
      await this.state.update(CONSENT_KEY, [...this.allowed(), id]);
    }
  }

  /** Forgets every service's permission for this workspace, so the next run asks again. */
  async forgetAll(): Promise<void> {
    await this.state.update(CONSENT_KEY, undefined);
  }

  private allowed(): string[] {
    const value = this.state.get<unknown>(CONSENT_KEY);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  }
}

/** What the user is asked about before code is sent. */
export interface CodeSharingQuestion {
  /** The service's name, e.g. "Anthropic (Claude)". */
  service: string;
  /** The files whose code would be sent. */
  files: readonly string[];
  /** Why, in a few words, e.g. "to map 8 tasks to code". */
  purpose: string;
}

/** The user's answer; undefined (box closed) counts as no. */
export type CodeSharingAnswer = 'once' | 'workspace' | 'no';

export type AskCodeSharing = (
  question: CodeSharingQuestion,
) => Thenable<CodeSharingAnswer | undefined> | Promise<CodeSharingAnswer | undefined>;

/** Why code is or is not sent this time. */
export type CodeSharingReason =
  'off' | 'local' | 'always' | 'allowed-for-workspace' | 'allowed-once' | 'declined';

export interface CodeSharingDecision {
  allowed: boolean;
  reason: CodeSharingReason;
}

export interface CodeSharingRequest {
  mode: CodeSharingMode;
  target: AiTarget;
  consent: CodeSharingConsent;
  /** Files whose code would be sent. With none, nothing is asked and nothing is sent. */
  files: readonly string[];
  purpose: string;
  ask?: AskCodeSharing;
}

/** Decides whether code may go to the service this time, asking the user if the mode says to. */
export async function decideCodeSharing(request: CodeSharingRequest): Promise<CodeSharingDecision> {
  const { mode, target, consent } = request;
  if (mode === 'off') {
    return { allowed: false, reason: 'off' };
  }
  if (request.files.length === 0) {
    return { allowed: false, reason: 'declined' };
  }
  if (target.provider === 'openai-compatible' && isLocalUrl(target.baseUrl ?? '')) {
    return { allowed: true, reason: 'local' };
  }
  if (mode === 'always') {
    return { allowed: true, reason: 'always' };
  }
  if (consent.isAllowed(target)) {
    return { allowed: true, reason: 'allowed-for-workspace' };
  }
  const ask = request.ask ?? askInVsCode;
  const answer = await ask({
    service: serviceLabel(target),
    files: request.files,
    purpose: request.purpose,
  });
  if (answer === 'workspace') {
    await consent.allow(target);
    return { allowed: true, reason: 'allowed-for-workspace' };
  }
  if (answer === 'once') {
    return { allowed: true, reason: 'allowed-once' };
  }
  return { allowed: false, reason: 'declined' };
}

const SHOWN_FILES = 10;

/** The question as a modal dialog. */
export const askInVsCode: AskCodeSharing = async (question) => {
  const listed = question.files.slice(0, SHOWN_FILES).map((file) => `• ${file}`);
  const more = question.files.length - listed.length;
  if (more > 0) {
    listed.push(`• and ${more} more`);
  }
  const choices = {
    once: 'Allow once',
    workspace: 'Always for this workspace',
    no: 'No, outline only',
  } as const;
  const picked = await vscode.window.showWarningMessage(
    `Send code to ${question.service} ${question.purpose}?`,
    {
      modal: true,
      detail: [
        `Only the parts of these files that matter for the tasks are sent. Secret files (.env, keys) never are. With "No", only file names and function names are sent and the suggestions are less exact.`,
        '',
        ...listed,
        '',
        'Change this any time with the setting taskMapper.llm.codeSharing.',
      ].join('\n'),
    },
    choices.once,
    choices.workspace,
    choices.no,
  );
  switch (picked) {
    case choices.once:
      return 'once';
    case choices.workspace:
      return 'workspace';
    case choices.no:
      return 'no';
    default:
      return undefined;
  }
};

/** One line for the Output panel saying what was sent and why. */
export function describeCodeSharing(
  decision: CodeSharingDecision,
  target: AiTarget,
  codePaths: readonly string[],
): string {
  const service = serviceLabel(target);
  if (!decision.allowed || codePaths.length === 0) {
    const why =
      decision.reason === 'off'
        ? 'code sharing is off'
        : decision.reason === 'declined'
          ? 'code was not allowed this time'
          : 'no code was needed';
    return `Sent the outline only to ${service} (${why}).`;
  }
  const why = {
    local: 'it runs on this computer',
    always: 'code sharing is set to always',
    'allowed-for-workspace': 'allowed for this workspace',
    'allowed-once': 'allowed once',
  }[decision.reason as Exclude<CodeSharingReason, 'off' | 'declined'>];
  return `Sent code from ${codePaths.length} file${codePaths.length === 1 ? '' : 's'} to ${service} (${why}): ${codePaths.join(', ')}`;
}
