import { TASK_STATUS_LABELS, isTransitionId, transitionsFrom } from '../models';
import type {
  Chunk,
  Correction,
  NewCode,
  Task,
  TaskMapping,
  TaskStatus,
  TransitionId,
  UsePlace,
} from '../models';

/** What the task modal shows: one task, its mapping if it has one, and its board's name. */
export interface TaskModalModel {
  task: Task;
  mapping?: TaskMapping;
  boardName: string;
}

/** Messages the page sends back to the extension. */
export type TaskModalMessage =
  | { type: 'openTarget'; index: number }
  | { type: 'mapTask' }
  | { type: 'transition'; id: TransitionId };

/** What the page may ask for right now: Open needs a target that exists, a move needs the right status. */
export interface AllowedMessages {
  targetCount: number;
  status: TaskStatus;
}

/** Lozenge colour group for each status, as in Jira: grey to do, blue in progress, green done. */
const STATUS_TONES: Record<TaskStatus, 'grey' | 'blue' | 'green' | 'yellow' | 'red'> = {
  not_mapped: 'grey',
  mapping: 'blue',
  mapped: 'green',
  needs_review: 'yellow',
  failed: 'red',
  to_do: 'grey',
  in_development: 'blue',
  in_review: 'blue',
  done: 'green',
  stale: 'yellow',
};

/** Statuses where mapping (again) is a natural next step, so the button is the main one. */
const MAP_FIRST: ReadonlySet<TaskStatus> = new Set([
  'not_mapped',
  'failed',
  'needs_review',
  'stale',
]);

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Makes text safe to put in HTML. Everything from the task file or the AI goes through this. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/** Checks a message from the page. Anything unexpected is ignored, never acted on. */
export function parseModalMessage(
  raw: unknown,
  { targetCount, status }: AllowedMessages,
): TaskModalMessage | undefined {
  if (typeof raw !== 'object' || raw === null) {
    return undefined;
  }
  const message = raw as Record<string, unknown>;
  if (message.type === 'mapTask') {
    return { type: 'mapTask' };
  }
  if (
    message.type === 'transition' &&
    isTransitionId(message.id) &&
    transitionsFrom(status).some((t) => t.id === message.id)
  ) {
    return { type: 'transition', id: message.id };
  }
  if (
    message.type === 'openTarget' &&
    Number.isInteger(message.index) &&
    (message.index as number) >= 0 &&
    (message.index as number) < targetCount
  ) {
    return { type: 'openTarget', index: message.index as number };
  }
  return undefined;
}

/** "L42–88", or "L42" for one line. */
export function describeChunk(chunk: Chunk): string {
  return chunk.startLine === chunk.endLine
    ? `L${chunk.startLine}`
    : `L${chunk.startLine}–${chunk.endLine}`;
}

const percent = (confidence: number) => `${Math.round(confidence * 100)}%`;

/** "18 Dec 2026, 13:05" in the user's own locale; the raw text if it isn't a date. */
function formatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function section(heading: string, body: string): string {
  return `<section><h2>${escapeHtml(heading)}</h2>${body}</section>`;
}

const paragraph = (text: string) => `<p class="text">${escapeHtml(text)}</p>`;
const muted = (text: string) => `<p class="muted">${escapeHtml(text)}</p>`;

function correctionBadge(correction: Correction | undefined): string {
  if (!correction) {
    return '';
  }
  return `<details class="correction"><summary><span class="badge warn">Corrected</span></summary><dl>
<dt>The AI first said</dt><dd>${escapeHtml(correction.said)}</dd>
<dt>Problem</dt><dd>${escapeHtml(correction.problem)}</dd>
<dt>Its reason, when asked again</dt><dd>${escapeHtml(correction.why)}</dd>
</dl></details>`;
}

function targetsSection(mapping: TaskMapping): string {
  if (mapping.targets.length === 0) {
    return section('Targets', muted('No existing code found for this task.'));
  }
  const items = mapping.targets.map((target, index) => {
    const where = target.symbol
      ? `${escapeHtml(target.path)} <span class="sep">›</span> ${escapeHtml(target.symbol)}`
      : escapeHtml(target.path);
    const lines =
      target.chunks.length === 0
        ? 'Whole file'
        : target.chunks.map(describeChunk).join(', ') +
          (target.chunks.length > 1 ? ` (${target.chunks.length} chunks)` : '');
    const pinned = target.pinned ? ' <span class="badge">Pinned</span>' : '';
    return `<li class="target">
<div class="row"><span><span class="rank">${index + 1}.</span> <code class="path">${where}</code></span>
<button class="link" data-action="openTarget" data-index="${index}" title="Open this place in the editor">Open</button></div>
<div class="meta"><span>${escapeHtml(lines)}</span><span class="confidence" title="How sure the AI is">${percent(target.confidence)} sure</span>${pinned}</div>
${target.reason ? `<p class="text">${escapeHtml(target.reason)}</p>` : ''}
${correctionBadge(target.correction)}
</li>`;
  });
  return section('Targets', `<ol class="targets">${items.join('')}</ol>`);
}

function usePlace(place: UsePlace): string {
  const where = place.symbol
    ? `${escapeHtml(place.path)} <span class="sep">›</span> ${escapeHtml(place.symbol)}`
    : escapeHtml(place.path);
  const line = place.line ? ` <span class="muted-inline">L${place.line}</span>` : '';
  const call = place.call ? `<pre class="code">${escapeHtml(place.call)}</pre>` : '';
  return `<li><code class="path">${where}</code>${line}<p class="text">${escapeHtml(place.note)}</p>${call}${correctionBadge(place.correction)}</li>`;
}

function newCodeItem(code: NewCode): string {
  const what =
    code.kind === 'function'
      ? `New function <code>${escapeHtml(code.name)}</code> in <code class="path">${escapeHtml(code.path)}</code>${code.line ? ` at L${code.line}` : ''}`
      : `New file <code class="path">${escapeHtml(code.path)}</code>`;
  const signature = code.signature ? `<pre class="code">${escapeHtml(code.signature)}</pre>` : '';
  const usedIn =
    code.usedIn.length > 0
      ? `<p class="label">Used in</p><ul class="used-in">${code.usedIn.map(usePlace).join('')}</ul>`
      : '';
  return `<li class="new-code">
<div class="row"><span><span class="plus" aria-hidden="true">＋</span> ${what}</span></div>
<div class="meta"><span class="confidence">${percent(code.confidence)} sure</span></div>
${signature}<p class="text">${escapeHtml(code.purpose)}</p>${usedIn}${correctionBadge(code.correction)}
</li>`;
}

function mainColumn({ task, mapping }: TaskModalModel): string {
  const parts: string[] = [];

  if (task.mappingNote && (task.status === 'needs_review' || task.status === 'failed')) {
    const heading = task.status === 'failed' ? 'Mapping failed' : 'Needs review';
    parts.push(
      `<div class="notice ${task.status === 'failed' ? 'error' : 'warn'}" role="status"><strong>${heading}:</strong> ${escapeHtml(task.mappingNote)}</div>`,
    );
  }

  parts.push(
    section(
      'Expected outcome',
      task.expectedOutcome ? paragraph(task.expectedOutcome) : muted('None given.'),
    ),
  );

  if (mapping) {
    parts.push(section('Brief', mapping.brief ? paragraph(mapping.brief) : muted('No brief.')));
    if (mapping.clarificationQuestion) {
      parts.push(
        `<div class="notice info" role="note"><strong>The AI asks:</strong> ${escapeHtml(mapping.clarificationQuestion)}</div>`,
      );
    }
  } else {
    parts.push(
      section(
        'Brief',
        muted(
          'Not mapped yet. Map this task to get a brief and the places in the code it touches.',
        ),
      ),
    );
  }

  const criteria = task.acceptanceCriteria ?? [];
  parts.push(
    section(
      'Acceptance criteria',
      criteria.length > 0
        ? `<ul class="criteria">${criteria.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>`
        : muted('None given.'),
    ),
  );

  if (mapping) {
    parts.push(targetsSection(mapping));
    if (mapping.newCode.length > 0) {
      parts.push(
        section(
          'New code',
          `<ul class="new-code-list">${mapping.newCode.map(newCodeItem).join('')}</ul>`,
        ),
      );
    }
    if (mapping.suggestedSubtasks?.length) {
      parts.push(
        section(
          'Suggested subtasks',
          `<ul>${mapping.suggestedSubtasks.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>`,
        ),
      );
    }
  }

  if (task.notes) {
    parts.push(section('Notes', paragraph(task.notes)));
  }
  return parts.join('\n');
}

function progressBlock(task: Task): string {
  if (!task.acceptanceCriteria?.length) {
    // Spec (UC4 edge cases): no criteria means nothing to measure progress against.
    return `<p class="muted">No criteria</p><p class="hint">Progress is tracked against acceptance criteria, so this task's status is moved by hand.</p>`;
  }
  const value = Math.max(0, Math.min(100, Math.round(task.progress)));
  const note = task.lastProgressNote
    ? `<p class="hint">${escapeHtml(task.lastProgressNote)}</p>`
    : '';
  const when = task.lastProgressAt
    ? `<p class="hint">Checked ${escapeHtml(formatWhen(task.lastProgressAt))}</p>`
    : '';
  return `<div class="progress"><progress max="100" value="${value}" aria-label="Progress">${value}%</progress><span>${value}%</span></div>${note}${when}`;
}

function field(label: string, value: string): string {
  return `<div class="field"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`;
}

/**
 * The side panel's buttons: the workflow moves open to this status, then Map.
 * One button is the main (filled) one: Map while the task still needs mapping
 * or review, otherwise the next step forward.
 */
function actionButtons(task: Task, mapped: boolean): string {
  const mapFirst = MAP_FIRST.has(task.status);
  const moves = transitionsFrom(task.status).map(
    (move, i) =>
      `<button class="${!mapFirst && i === 0 ? 'primary' : 'secondary'}" data-action="transition" data-transition="${move.id}">${escapeHtml(move.label)}</button>`,
  );
  const busy = task.status === 'mapping';
  const mapLabel = busy ? 'Mapping…' : mapped ? 'Map again' : 'Map this task';
  const map = `<button class="${mapFirst ? 'primary' : 'secondary'}" data-action="mapTask"${busy ? ' disabled' : ''}>${mapLabel}</button>`;
  return `<div class="actions">${mapFirst ? [map, ...moves].join('') : [...moves, map].join('')}</div>`;
}

function sideColumn({ task, mapping, boardName }: TaskModalModel): string {
  return `<aside>
${actionButtons(task, !!mapping)}
<dl class="details">
${field('Status', `<span class="lozenge ${STATUS_TONES[task.status]}">${escapeHtml(TASK_STATUS_LABELS[task.status])}</span>`)}
${field('Assignee', task.assignee ? escapeHtml(task.assignee) : '<span class="muted-inline">Unassigned</span>')}
${field('Progress', progressBlock(task))}
${field('Board', escapeHtml(boardName))}
${field('Task ID', `<code>${escapeHtml(task.id)}</code>`)}
${field('Source row', String(task.sourceRow))}
${mapping ? field('Mapped', escapeHtml(formatWhen(mapping.mappedAt))) : ''}
</dl>
</aside>`;
}

/**
 * The task modal's page: a Jira-style ticket with the task's details on the
 * left and its status, assignee and progress on the right. All text is
 * escaped, and the content security policy lets only this page's own style
 * and script run, so nothing in a task or an AI answer can run code. The
 * nonce should be a fresh random value per panel.
 */
export function renderTaskModal(model: TaskModalModel, nonceValue: string): string {
  const { task, boardName } = model;
  const nonce = escapeHtml(nonceValue);
  const csp = [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(task.title)}</title>
<style nonce="${nonce}">${STYLES}</style>
</head>
<body>
<header>
<p class="crumbs">${escapeHtml(boardName)} <span class="sep">/</span> ${escapeHtml(task.id)}</p>
<h1>${escapeHtml(task.title)}</h1>
</header>
<div class="layout">
<main>
${mainColumn(model)}
</main>
${sideColumn(model)}
</div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

/** Sends button clicks to the extension. The page holds no other logic. */
const SCRIPT = `(() => {
  const vscode = acquireVsCodeApi();
  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    if (!button || button.disabled) { return; }
    const message = { type: button.dataset.action };
    if (button.dataset.index !== undefined) { message.index = Number(button.dataset.index); }
    if (button.dataset.transition !== undefined) { message.id = button.dataset.transition; }
    vscode.postMessage(message);
  });
})();`;

/** Uses VS Code's theme colours, so the modal matches light, dark and high-contrast themes. */
const STYLES = `
:root { color-scheme: light dark; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 20px 28px 40px; line-height: 1.5; }
header { margin-bottom: 16px; }
.crumbs { margin: 0 0 4px; color: var(--vscode-descriptionForeground); font-size: 0.9em; }
h1 { font-size: 1.6em; font-weight: 600; margin: 0; line-height: 1.3; overflow-wrap: anywhere; }
h2 { font-size: 0.85em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); margin: 0 0 6px; }
section { margin-bottom: 20px; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: 32px; align-items: start; }
@media (max-width: 680px) { .layout { grid-template-columns: minmax(0, 1fr); } }
.text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.muted { margin: 0; color: var(--vscode-descriptionForeground); font-style: italic; }
.muted-inline, .sep { color: var(--vscode-descriptionForeground); }
.hint { margin: 4px 0 0; color: var(--vscode-descriptionForeground); font-size: 0.9em; }
.label { margin: 8px 0 2px; font-weight: 600; font-size: 0.9em; }
code, .code { font-family: var(--vscode-editor-font-family); font-size: 0.95em; }
.path { overflow-wrap: anywhere; }
pre.code { margin: 6px 0; padding: 6px 8px; background: var(--vscode-textCodeBlock-background); border-radius: 3px; white-space: pre-wrap; overflow-wrap: anywhere; }
ul, ol { margin: 0; padding-left: 20px; }
.criteria li, .targets > li, .new-code-list > li { margin-bottom: 8px; }
.targets > li, .new-code-list > li { padding: 8px 10px; border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, transparent)); border-radius: 4px; }
.targets, .new-code-list { padding-left: 0; list-style: none; }
.rank { color: var(--vscode-descriptionForeground); }
.used-in li { margin-bottom: 6px; }
.row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
.meta { display: flex; flex-wrap: wrap; gap: 12px; margin: 2px 0 4px; color: var(--vscode-descriptionForeground); font-size: 0.9em; }
.plus { color: var(--vscode-charts-green); font-weight: 700; }
.badge { display: inline-block; padding: 0 6px; border-radius: 3px; font-size: 0.8em; font-weight: 600; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.badge.warn { background: color-mix(in srgb, var(--vscode-charts-yellow) 30%, transparent); color: var(--vscode-foreground); }
.correction { margin-top: 4px; }
.correction summary { cursor: pointer; list-style: none; }
.correction dl { margin: 6px 0 0; padding: 6px 8px; border-left: 2px solid var(--vscode-charts-yellow); }
.correction dt { font-weight: 600; font-size: 0.9em; }
.correction dd { margin: 0 0 4px; overflow-wrap: anywhere; }
.notice { padding: 8px 12px; border-radius: 4px; margin-bottom: 16px; border-left: 3px solid; }
.notice.warn { border-color: var(--vscode-charts-yellow); background: color-mix(in srgb, var(--vscode-charts-yellow) 12%, transparent); }
.notice.error { border-color: var(--vscode-charts-red); background: color-mix(in srgb, var(--vscode-charts-red) 12%, transparent); }
.notice.info { border-color: var(--vscode-charts-blue); background: color-mix(in srgb, var(--vscode-charts-blue) 12%, transparent); }
aside { border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, transparent)); border-radius: 4px; padding: 12px 14px; }
.actions { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
.details { margin: 0; }
.field { margin-bottom: 12px; }
.field dt { font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-bottom: 2px; }
.field dd { margin: 0; overflow-wrap: anywhere; }
.lozenge { display: inline-block; padding: 1px 6px; border-radius: 3px; font-size: 0.8em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em; }
.lozenge.grey { background: color-mix(in srgb, var(--vscode-descriptionForeground) 22%, transparent); }
.lozenge.blue { background: color-mix(in srgb, var(--vscode-charts-blue) 30%, transparent); }
.lozenge.green { background: color-mix(in srgb, var(--vscode-charts-green) 30%, transparent); }
.lozenge.yellow { background: color-mix(in srgb, var(--vscode-charts-yellow) 35%, transparent); }
.lozenge.red { background: color-mix(in srgb, var(--vscode-charts-red) 30%, transparent); }
.progress { display: flex; align-items: center; gap: 8px; }
progress { flex: 1; height: 8px; appearance: none; border: none; border-radius: 4px; overflow: hidden; background: color-mix(in srgb, var(--vscode-descriptionForeground) 25%, transparent); }
progress::-webkit-progress-bar { background: transparent; }
progress::-webkit-progress-value { background: var(--vscode-progressBar-background, var(--vscode-charts-green)); border-radius: 4px; }
button { font-family: inherit; font-size: inherit; cursor: pointer; border-radius: 2px; }
button:disabled { opacity: 0.6; cursor: default; }
button.primary, button.secondary { width: 100%; padding: 5px 10px; border: 1px solid var(--vscode-button-border, transparent); }
button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
button.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
button.secondary:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
button.link { background: none; border: none; padding: 0; color: var(--vscode-textLink-foreground); white-space: nowrap; }
button.link:hover { text-decoration: underline; }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
`;
