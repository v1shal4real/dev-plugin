import * as vscode from 'vscode';
import { CONFIG_SECTION, SETTING_KEYS } from '../constants';
import { uriForIndexedPath } from '../mapper';
import type { Chunk, Target, Task } from '../models';
import { isShowMappedLinesEnabled } from '../settings';
import type { BoardStore, MappingStore, TaskStore } from '../store';

/** The stores the decorations read from. */
export interface MappedLinesSources {
  boards: BoardStore;
  tasks: TaskStore;
  mappings: MappingStore;
}

/**
 * One colour per task in a file, in board order. Picked to stay readable on
 * light and dark themes; a seventh task in the same file reuses the first.
 */
export const MAPPED_LINE_COLORS = [
  '#3B82F6',
  '#F59E0B',
  '#10B981',
  '#A855F7',
  '#EC4899',
  '#14B8A6',
] as const;

/** A place in one file that one task will change. */
export interface FilePlace {
  task: Task;
  target: Target;
}

/** The lines one task covers in a file, with the colour it was given there. */
export interface TaskLines {
  task: Task;
  /** Index into `MAPPED_LINE_COLORS`. */
  color: number;
  /** Lines inside the file, 1-based and inclusive, with the place they came from. */
  ranges: { chunk: Chunk; target: Target }[];
}

/**
 * Works out what to draw in a file of `lineCount` lines: tasks in the order
 * given, each with its own colour, so two tasks in one file never share one
 * (up to six). Done tasks, whole-file targets and lines past the end of the
 * file are left out. A chunk running past the end is cut at the last line.
 */
export function linesForFile(places: readonly FilePlace[], lineCount: number): TaskLines[] {
  const byTask = new Map<string, TaskLines>();
  for (const { task, target } of places) {
    if (task.status === 'done') {
      continue;
    }
    for (const chunk of target.chunks) {
      if (chunk.startLine < 1 || chunk.startLine > lineCount) {
        continue;
      }
      const fitted = {
        ...chunk,
        endLine: Math.min(Math.max(chunk.startLine, chunk.endLine), lineCount),
      };
      let entry = byTask.get(task.id);
      if (!entry) {
        entry = { task, color: byTask.size % MAPPED_LINE_COLORS.length, ranges: [] };
        byTask.set(task.id, entry);
      }
      entry.ranges.push({ chunk: fitted, target });
    }
  }
  return [...byTask.values()];
}

/** A thin bar in the gutter; one per line, so a range reads as one stripe. */
function gutterBar(color: string): vscode.Uri {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect x="6" y="0" width="3" height="16" fill="${color}"/></svg>`;
  return vscode.Uri.parse(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);
}

/** `#3B82F6` with an alpha of `alpha` (0 to 1), as `rgba(…)`. */
function tint(color: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function hoverFor(task: Task, target: Target): vscode.MarkdownString {
  const tip = new vscode.MarkdownString();
  tip.appendMarkdown('**Task Mapper:** ');
  tip.appendText(`${task.id} · ${task.title}`);
  tip.appendMarkdown('\n\n');
  const place = target.symbol ? `${target.symbol} · ` : '';
  tip.appendText(`${place}${Math.round(target.confidence * 100)}% sure`);
  if (target.reason) {
    tip.appendMarkdown('\n\n');
    tip.appendText(target.reason);
  }
  return tip;
}

/**
 * Marks the lines that tasks on the active board will change, in every open
 * editor: a coloured bar in the gutter, a light background and a mark in the
 * scroll bar, one colour per task in each file. Hovering the lines names the
 * task. Redraws when boards, tasks, mappings, open editors or the
 * `taskMapper.editor.showMappedLines` setting change.
 */
export class MappedLineDecorations implements vscode.Disposable {
  private readonly types = MAPPED_LINE_COLORS.map((color) =>
    vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: tint(color, 0.1),
      gutterIconPath: gutterBar(color),
      gutterIconSize: 'contain',
      overviewRulerColor: color,
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    }),
  );
  private readonly subscriptions: vscode.Disposable[];
  private readonly drawn = new Map<string, TaskLines[]>();

  constructor(private readonly sources: MappedLinesSources) {
    const refresh = () => this.refresh();
    this.subscriptions = [
      sources.boards.onDidChange(refresh),
      sources.tasks.onDidChange(refresh),
      sources.mappings.onDidChange(refresh),
      vscode.window.onDidChangeVisibleTextEditors(refresh),
      vscode.workspace.onDidChangeWorkspaceFolders(refresh),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`${CONFIG_SECTION}.${SETTING_KEYS.editorShowMappedLines}`)) {
          refresh();
        }
      }),
    ];
    this.refresh();
  }

  /** Redraws every open editor. */
  refresh(): void {
    const places = isShowMappedLinesEnabled()
      ? this.placesByFile()
      : new Map<string, FilePlace[]>();
    this.drawn.clear();
    for (const editor of vscode.window.visibleTextEditors) {
      const uri = editor.document.uri.toString();
      const lines = linesForFile(places.get(uri) ?? [], editor.document.lineCount);
      this.drawn.set(uri, lines);
      this.types.forEach((type, color) => {
        const ranges = lines
          .filter((entry) => entry.color === color)
          .flatMap(({ task, ranges }) =>
            ranges.map(({ chunk, target }) => ({
              range: new vscode.Range(chunk.startLine - 1, 0, chunk.endLine - 1, 0),
              hoverMessage: hoverFor(task, target),
            })),
          );
        editor.setDecorations(type, ranges);
      });
    }
  }

  /** What was last drawn in an open file, for tests. */
  drawnIn(uri: vscode.Uri): readonly TaskLines[] {
    return this.drawn.get(uri.toString()) ?? [];
  }

  /** Every mapped place on the active board, by file address, tasks in board order. */
  private placesByFile(): Map<string, FilePlace[]> {
    const byFile = new Map<string, FilePlace[]>();
    const board = this.sources.boards.active();
    if (!board) {
      return byFile;
    }
    const folders = vscode.workspace.workspaceFolders ?? [];
    const mappings = this.sources.mappings.all(board.id);
    for (const task of this.sources.tasks.list(board.id)) {
      for (const target of mappings[task.id]?.targets ?? []) {
        const uri = uriForIndexedPath(target.path, folders)?.toString();
        if (uri) {
          const list = byFile.get(uri) ?? [];
          list.push({ task, target });
          byFile.set(uri, list);
        }
      }
    }
    return byFile;
  }

  dispose(): void {
    this.subscriptions.forEach((sub) => sub.dispose());
    this.types.forEach((type) => type.dispose());
  }
}
