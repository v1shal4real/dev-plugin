import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import type { Chunk } from '../models';

/** Set while chunks are being navigated, for the Next/Previous keyboard shortcuts. */
export const NAVIGATOR_CONTEXT_KEY = 'taskMapper.chunkNavigatorActive';

/** What the navigator shows beside "1 of N": the task and the place in the code. */
export interface NavigatorLabel {
  taskTitle: string;
  /** e.g. "src/auth/login.ts › handleLogin". */
  place: string;
}

/** A chunk fitted to the file as it is now. `clamped` is true if it had to be moved to fit. */
export interface FittedChunk extends Chunk {
  clamped: boolean;
}

/**
 * Fits a chunk inside a file of `lineCount` lines (spec: UC4 edge cases, "line
 * range past the end of the file": open at the nearest valid line).
 */
export function fitChunk(chunk: Chunk, lineCount: number): FittedChunk {
  const last = Math.max(1, lineCount);
  const startLine = Math.min(Math.max(1, chunk.startLine), last);
  const endLine = Math.min(Math.max(startLine, chunk.endLine), last);
  return {
    ...chunk,
    startLine,
    endLine,
    clamped: startLine !== chunk.startLine || endLine !== chunk.endLine,
  };
}

/** The next (or previous, with step -1) chunk index, wrapping around at either end. */
export function stepIndex(index: number, count: number, step: 1 | -1): number {
  return count > 0 ? (((index + step) % count) + count) % count : 0;
}

interface Session {
  uri: string;
  chunks: FittedChunk[];
  index: number;
  label: NavigatorLabel;
}

/**
 * Highlights one chunk of a target at a time and shows "2 of 3" in the status
 * bar, with Previous and Next buttons (spec: UC4, chunk navigation). Next on
 * the last chunk goes back to the first. Switching to another file hides the
 * buttons; coming back shows them again. Closing the file, opening another
 * target or clicking "2 of 3" ends it.
 */
export class ChunkNavigator implements vscode.Disposable {
  private readonly highlight = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.rangeHighlightForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  private readonly previousItem: vscode.StatusBarItem;
  private readonly positionItem: vscode.StatusBarItem;
  private readonly nextItem: vscode.StatusBarItem;
  private readonly subscriptions: vscode.Disposable[];
  private session: Session | undefined;

  constructor() {
    // Higher priority sits further left, so they read: ↑  2 of 3  ↓.
    this.previousItem = this.item('previous', 103, '$(chevron-up)', COMMAND_IDS.previousChunk);
    this.positionItem = this.item('position', 102, '', COMMAND_IDS.stopChunkNavigation);
    this.nextItem = this.item('next', 101, '$(chevron-down)', COMMAND_IDS.nextChunk);
    this.previousItem.tooltip = 'Previous chunk';
    this.nextItem.tooltip = 'Next chunk';
    this.subscriptions = [
      vscode.window.onDidChangeActiveTextEditor(() => this.update()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.update()),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        if (doc.uri.toString() === this.session?.uri) {
          this.stop();
        }
      }),
    ];
  }

  /**
   * Starts navigating `chunks` in `editor`, at chunk `index`: highlights it,
   * puts the cursor on its first line and scrolls it to the middle. Replaces
   * any navigation already going on.
   */
  start(
    editor: vscode.TextEditor,
    chunks: readonly FittedChunk[],
    index: number,
    label: NavigatorLabel,
  ): void {
    this.clearHighlight();
    if (chunks.length === 0) {
      this.session = undefined;
      this.update();
      return;
    }
    this.session = {
      uri: editor.document.uri.toString(),
      chunks: [...chunks],
      index: Math.min(Math.max(0, index), chunks.length - 1),
      label,
    };
    this.reveal(editor);
  }

  /** Moves to the next chunk; after the last, back to the first. */
  next(): void {
    this.step(1);
  }

  /** Moves to the previous chunk; before the first, to the last. */
  previous(): void {
    this.step(-1);
  }

  /** Ends navigation: removes the highlight and the status bar buttons. */
  stop(): void {
    this.clearHighlight();
    this.session = undefined;
    this.update();
  }

  /** Where navigation is, for tests and other views: the file, the chunk index and how many. */
  get position(): { uri: string; index: number; count: number } | undefined {
    const session = this.session;
    return session && { uri: session.uri, index: session.index, count: session.chunks.length };
  }

  /** The status bar text, e.g. "2 of 3"; empty when hidden. */
  get statusText(): string {
    return this.positionItem.text;
  }

  dispose(): void {
    this.subscriptions.forEach((sub) => sub.dispose());
    this.highlight.dispose();
    [this.previousItem, this.positionItem, this.nextItem].forEach((item) => item.dispose());
    void vscode.commands.executeCommand('setContext', NAVIGATOR_CONTEXT_KEY, false);
  }

  private item(id: string, priority: number, text: string, command: string): vscode.StatusBarItem {
    const item = vscode.window.createStatusBarItem(
      `taskMapper.chunk.${id}`,
      vscode.StatusBarAlignment.Left,
      priority,
    );
    item.name = 'Task Mapper chunk navigation';
    item.text = text;
    item.command = command;
    return item;
  }

  private step(step: 1 | -1): void {
    const session = this.session;
    const editor = session && this.editorFor(session);
    if (!session || !editor) {
      return;
    }
    session.index = stepIndex(session.index, session.chunks.length, step);
    this.reveal(editor);
  }

  private reveal(editor: vscode.TextEditor): void {
    const session = this.session!;
    const chunk = session.chunks[session.index];
    const range = new vscode.Range(chunk.startLine - 1, 0, chunk.endLine - 1, 0);
    const start = new vscode.Position(chunk.startLine - 1, 0);
    // The cursor goes to the start, without selecting the chunk, so typing can't replace it.
    editor.selection = new vscode.Selection(start, start);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    this.update();
  }

  /** The visible editor showing the session's file, preferring the active one. */
  private editorFor(session: Session): vscode.TextEditor | undefined {
    const active = vscode.window.activeTextEditor;
    if (active?.document.uri.toString() === session.uri) {
      return active;
    }
    return vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === session.uri);
  }

  /** Draws the highlight and shows or hides the buttons to match the session and the active file. */
  private update(): void {
    const session = this.session;
    for (const editor of vscode.window.visibleTextEditors) {
      const ours = session && editor.document.uri.toString() === session.uri;
      if (ours) {
        const chunk = session.chunks[session.index];
        editor.setDecorations(this.highlight, [
          new vscode.Range(chunk.startLine - 1, 0, chunk.endLine - 1, 0),
        ]);
      }
    }

    const showing =
      !!session && vscode.window.activeTextEditor?.document.uri.toString() === session.uri;
    void vscode.commands.executeCommand('setContext', NAVIGATOR_CONTEXT_KEY, showing);
    if (!showing || !session) {
      this.positionItem.text = '';
      [this.previousItem, this.positionItem, this.nextItem].forEach((item) => item.hide());
      return;
    }

    const { chunks, index, label } = session;
    const chunk = chunks[index];
    const lines =
      chunk.startLine === chunk.endLine
        ? `line ${chunk.startLine}`
        : `lines ${chunk.startLine}–${chunk.endLine}`;
    this.positionItem.text = `$(location) ${index + 1} of ${chunks.length}`;
    const tip = new vscode.MarkdownString();
    tip.appendText(`${label.taskTitle}\n\n${label.place}, ${lines}`);
    if (chunk.clamped) {
      tip.appendText(
        '\n\nThese lines were past the end of the file, so the nearest lines are shown.',
      );
    }
    tip.appendText('\n\nClick to stop highlighting.');
    this.positionItem.tooltip = tip;
    const many = chunks.length > 1;
    this.positionItem.show();
    for (const item of [this.previousItem, this.nextItem]) {
      if (many) {
        item.show();
      } else {
        item.hide();
      }
    }
  }

  private clearHighlight(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      editor.setDecorations(this.highlight, []);
    }
  }
}
