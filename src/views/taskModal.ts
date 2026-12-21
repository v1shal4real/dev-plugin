import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import { getLogger } from '../logger';
import type { BoardStore, MappingStore, TaskStore } from '../store';
import { parseModalMessage, renderTaskModal } from './taskModalHtml';
import type { TaskModalModel } from './taskModalHtml';

/** The webview type, so VS Code can tell task modals apart from other panels. */
export const TASK_MODAL_VIEW_TYPE = 'taskMapper.taskModal';

/** The stores the modal reads from. */
export interface TaskModalSources {
  boards: BoardStore;
  tasks: TaskStore;
  mappings: MappingStore;
}

/** Runs a command. Tests pass their own to see what a button would do. */
export type RunCommand = (command: string, ...args: unknown[]) => Thenable<unknown>;

/** Which target Open Target opens. The modal's Open button passes the first three. */
export interface OpenTargetArgs {
  boardId: string;
  taskId: string;
  targetIndex: number;
  /** The chunk to start at; the first if left out. */
  chunkIndex?: number;
}

interface OpenPanel {
  panel: vscode.WebviewPanel;
  boardId: string;
  taskId: string;
  nonce: string;
}

const panelKey = (boardId: string, taskId: string) => `${boardId}/${taskId}`;

/**
 * Jira-style task modals (spec: UC4). Each task opens in its own editor tab;
 * opening a task that is already open brings its tab to the front. Open
 * modals redraw when their task or its mapping changes, and close when their
 * task is removed from its board.
 */
export class TaskModal implements vscode.Disposable {
  private readonly panels = new Map<string, OpenPanel>();
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly sources: TaskModalSources,
    private readonly extensionUri: vscode.Uri,
    private readonly run: RunCommand = vscode.commands.executeCommand,
  ) {
    const refreshBoard = (boardId: string) => this.refreshBoard(boardId);
    this.subscriptions = [
      sources.tasks.onDidChange(refreshBoard),
      sources.mappings.onDidChange(refreshBoard),
      sources.boards.onDidChange(() => this.closeMissing()),
    ];
  }

  /** Opens the task's modal, or brings it to the front. Resolves to false if there is no such task. */
  show(boardId: string, taskId: string): boolean {
    const model = this.modelFor(boardId, taskId);
    if (!model) {
      return false;
    }
    const key = panelKey(boardId, taskId);
    const open = this.panels.get(key);
    if (open) {
      open.panel.reveal();
      return true;
    }

    const panel = vscode.window.createWebviewPanel(
      TASK_MODAL_VIEW_TYPE,
      model.task.title,
      vscode.ViewColumn.Active,
      // Scripts only send button clicks back; the page loads no files at all.
      { enableScripts: true, localResourceRoots: [] },
    );
    panel.iconPath = vscode.Uri.joinPath(
      this.extensionUri,
      'resources',
      'icons',
      'task-mapper.svg',
    );
    const entry: OpenPanel = { panel, boardId, taskId, nonce: randomBytes(16).toString('base64') };
    this.panels.set(key, entry);

    panel.webview.onDidReceiveMessage((message: unknown) =>
      this.handleMessage(boardId, taskId, message),
    );
    panel.onDidDispose(() => this.panels.delete(key));
    this.render(entry, model);
    return true;
  }

  /** The open panel for a task, if any. */
  panelFor(boardId: string, taskId: string): vscode.WebviewPanel | undefined {
    return this.panels.get(panelKey(boardId, taskId))?.panel;
  }

  /** How many task modals are open. */
  get openCount(): number {
    return this.panels.size;
  }

  /**
   * Acts on a message from a task's page: Open runs Open Target for that
   * target, a status button runs its command (Start Work and so on) and Map
   * runs Map Tasks to Code for the task. Anything else, including a move the
   * task's current status doesn't allow, is ignored.
   */
  async handleMessage(boardId: string, taskId: string, raw: unknown): Promise<void> {
    const task = this.sources.tasks.get(boardId, taskId);
    if (!task) {
      return;
    }
    const targetCount = this.sources.mappings.get(boardId, taskId)?.targets.length ?? 0;
    const message = parseModalMessage(raw, { targetCount, status: task.status });
    if (!message) {
      getLogger().warn(`Ignored an unexpected message from the modal for task ${taskId}.`);
      return;
    }
    try {
      if (message.type === 'openTarget') {
        const args: OpenTargetArgs = { boardId, taskId, targetIndex: message.index };
        await this.run(COMMAND_IDS.openTarget, args);
      } else if (message.type === 'transition') {
        await this.run(COMMAND_IDS[message.id], { boardId, taskId });
      } else {
        await this.run(COMMAND_IDS.mapTasks, { kind: 'task', task });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      getLogger().error(`Task modal action failed for task ${taskId}: ${reason}`);
      void vscode.window.showErrorMessage(`Task Mapper: ${reason}`);
    }
  }

  dispose(): void {
    this.subscriptions.forEach((sub) => sub.dispose());
    // Copied first: disposing a panel removes it from the map.
    [...this.panels.values()].forEach(({ panel }) => panel.dispose());
    this.panels.clear();
  }

  private modelFor(boardId: string, taskId: string): TaskModalModel | undefined {
    const board = this.sources.boards.get(boardId);
    const task = board && this.sources.tasks.get(boardId, taskId);
    if (!board || !task) {
      return undefined;
    }
    return { task, mapping: this.sources.mappings.get(boardId, taskId), boardName: board.name };
  }

  private render(entry: OpenPanel, model: TaskModalModel): void {
    entry.panel.title = model.task.title;
    const html = renderTaskModal(model, entry.nonce);
    // Setting the same page again would reload it and lose the scroll position.
    if (entry.panel.webview.html !== html) {
      entry.panel.webview.html = html;
    }
  }

  private refreshBoard(boardId: string): void {
    for (const entry of [...this.panels.values()]) {
      if (entry.boardId !== boardId) {
        continue;
      }
      const model = this.modelFor(entry.boardId, entry.taskId);
      if (model) {
        this.render(entry, model);
      } else {
        entry.panel.dispose();
      }
    }
  }

  /** Closes modals whose board was deleted. */
  private closeMissing(): void {
    for (const entry of [...this.panels.values()]) {
      if (!this.modelFor(entry.boardId, entry.taskId)) {
        entry.panel.dispose();
      }
    }
  }
}
