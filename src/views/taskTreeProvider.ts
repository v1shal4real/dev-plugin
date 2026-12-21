import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import { uriForIndexedPath } from '../mapper';
import { TASK_STATUSES, TASK_STATUS_LABELS } from '../models';
import type { Target, Task, TaskStatus } from '../models';
import type { BoardStore, MappingStore, TaskStore } from '../store';
import type { OpenTargetArgs } from './taskModal';
import { describeChunk } from './taskModalHtml';

/** A status header, with the active board's tasks in that status below it. */
export interface StatusNode {
  kind: 'status';
  boardId: string;
  status: TaskStatus;
  tasks: Task[];
}

export interface TaskNode {
  kind: 'task';
  task: Task;
}

/** One mapped place of a task, shown below it; a click opens the code there. */
export interface TargetNode {
  kind: 'target';
  task: Task;
  targetIndex: number;
  target: Target;
}

/** A node in the Tasks sidebar. */
export type TaskTreeNode = StatusNode | TaskNode | TargetNode;

/** The stores the tree reads from. */
export interface TaskTreeSources {
  boards: BoardStore;
  tasks: TaskStore;
  mappings: MappingStore;
}

/** The `contextValue` of a target node. */
export const TARGET_CONTEXT = 'taskMapper.target';

/** A task node's `contextValue` is this followed by its status, e.g. `taskMapper.task.in_review`. */
export const TASK_CONTEXT_PREFIX = 'taskMapper.task.';

/** Icon and colour shown beside a task for each status. */
const STATUS_ICONS: Record<TaskStatus, [icon: string, color?: string]> = {
  not_mapped: ['circle-large-outline'],
  mapping: ['sync~spin', 'charts.blue'],
  mapped: ['pass', 'charts.green'],
  needs_review: ['eye', 'charts.yellow'],
  failed: ['error', 'charts.red'],
  to_do: ['circle-outline'],
  in_development: ['play-circle', 'charts.blue'],
  in_review: ['git-pull-request', 'charts.purple'],
  done: ['pass-filled', 'charts.green'],
  stale: ['history', 'charts.orange'],
};

export function statusIcon(status: TaskStatus): vscode.ThemeIcon {
  const [icon, color] = STATUS_ICONS[status];
  return new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
}

/**
 * Groups tasks by status, in workflow order. Statuses with no tasks are left
 * out; tasks keep their board order within a group.
 */
export function groupByStatus(boardId: string, tasks: readonly Task[]): StatusNode[] {
  return TASK_STATUSES.map((status) => ({
    kind: 'status' as const,
    boardId,
    status,
    tasks: tasks.filter((task) => task.status === status),
  })).filter((group) => group.tasks.length > 0);
}

function taskTooltip(task: Task): vscode.MarkdownString {
  const tip = new vscode.MarkdownString();
  tip.appendMarkdown('**');
  tip.appendText(task.title);
  tip.appendMarkdown('**\n\n');
  tip.appendText(`${task.id} · ${TASK_STATUS_LABELS[task.status]} · Row ${task.sourceRow}`);
  if (task.mappingNote) {
    tip.appendMarkdown('\n\n');
    tip.appendText(task.mappingNote);
  }
  if (task.expectedOutcome) {
    tip.appendMarkdown('\n\n');
    tip.appendText(task.expectedOutcome);
  }
  const criteria = task.acceptanceCriteria?.length ?? 0;
  if (criteria > 0) {
    tip.appendMarkdown('\n\n');
    tip.appendText(`${criteria} acceptance ${criteria === 1 ? 'criterion' : 'criteria'}`);
  }
  return tip;
}

/** "L12–40, L55–60", or "Whole file" when the target has no line ranges. */
export function describeLines(target: Target): string {
  return target.chunks.length > 0 ? target.chunks.map(describeChunk).join(', ') : 'Whole file';
}

/** "handleLogin · L12–40, L55–60", "L12–40" or "Whole file". */
export function describeTargetLines(target: Target): string {
  const lines = describeLines(target);
  return target.symbol ? `${target.symbol} · ${lines}` : lines;
}

function targetTooltip(target: Target): vscode.MarkdownString {
  const tip = new vscode.MarkdownString();
  tip.appendMarkdown('**');
  tip.appendText(target.path);
  tip.appendMarkdown('**\n\n');
  tip.appendText(`${describeTargetLines(target)} · ${Math.round(target.confidence * 100)}% sure`);
  if (target.reason) {
    tip.appendMarkdown('\n\n');
    tip.appendText(target.reason);
  }
  return tip;
}

/**
 * Supplies the Tasks sidebar: the active board's tasks, grouped under status
 * headers. Refreshes itself when boards or tasks change. With no active board,
 * or an empty one, the tree is empty and VS Code shows the welcome message.
 */
export class TaskTreeProvider implements vscode.TreeDataProvider<TaskTreeNode>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<TaskTreeNode | undefined>();
  private readonly subscriptions: vscode.Disposable[];

  readonly onDidChangeTreeData = this.changeEmitter.event;

  constructor(private readonly sources: TaskTreeSources) {
    this.subscriptions = [
      sources.boards.onDidChange(() => this.refresh()),
      sources.tasks.onDidChange(() => this.refresh()),
      sources.mappings.onDidChange(() => this.refresh()),
    ];
  }

  /** Re-renders the whole tree. */
  refresh(): void {
    this.changeEmitter.fire(undefined);
  }

  getTreeItem(node: TaskTreeNode): vscode.TreeItem {
    if (node.kind === 'status') {
      const item = new vscode.TreeItem(
        TASK_STATUS_LABELS[node.status],
        vscode.TreeItemCollapsibleState.Expanded,
      );
      // Includes the board so each board keeps its own expanded/collapsed state.
      item.id = `${node.boardId}/status/${node.status}`;
      item.description = String(node.tasks.length);
      item.contextValue = 'taskMapper.statusGroup';
      return item;
    }

    if (node.kind === 'target') {
      return this.targetItem(node);
    }

    const { task } = node;
    // A mapped task folds open to its places in the code; VS Code remembers which are open.
    const item = new vscode.TreeItem(
      task.title,
      this.targetsOf(task).length > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    item.id = `${task.boardId}/task/${task.id}`;
    item.description = `${TASK_STATUS_LABELS[task.status]} · Row ${task.sourceRow}`;
    item.iconPath = statusIcon(task.status);
    item.tooltip = taskTooltip(task);
    // Carries the status, so the right-click menu offers only the moves that apply.
    item.contextValue = `${TASK_CONTEXT_PREFIX}${task.status}`;
    item.command = {
      command: COMMAND_IDS.openTask,
      title: 'Open Task',
      arguments: [node],
    };
    return item;
  }

  private targetItem({ task, targetIndex, target }: TargetNode): vscode.TreeItem {
    const item = new vscode.TreeItem(target.path, vscode.TreeItemCollapsibleState.None);
    item.id = `${task.boardId}/task/${task.id}/target/${targetIndex}`;
    item.description = describeTargetLines(target);
    item.tooltip = targetTooltip(target);
    // With the file's address, VS Code shows the icon for its file type.
    item.resourceUri = uriForIndexedPath(target.path, vscode.workspace.workspaceFolders ?? []);
    item.iconPath = vscode.ThemeIcon.File;
    item.contextValue = TARGET_CONTEXT;
    const args: OpenTargetArgs = { boardId: task.boardId, taskId: task.id, targetIndex };
    item.command = { command: COMMAND_IDS.openTarget, title: 'Open Target', arguments: [args] };
    return item;
  }

  private targetsOf(task: Task): Target[] {
    return this.sources.mappings.get(task.boardId, task.id)?.targets ?? [];
  }

  getChildren(node?: TaskTreeNode): TaskTreeNode[] {
    if (node?.kind === 'status') {
      return node.tasks.map((task) => ({ kind: 'task', task }));
    }
    if (node?.kind === 'task') {
      return this.targetsOf(node.task).map((target, targetIndex) => ({
        kind: 'target',
        task: node.task,
        targetIndex,
        target,
      }));
    }
    if (node) {
      return [];
    }
    const board = this.sources.boards.active();
    return board ? groupByStatus(board.id, this.sources.tasks.list(board.id)) : [];
  }

  getParent(node: TaskTreeNode): TaskTreeNode | undefined {
    if (node.kind === 'status') {
      return undefined;
    }
    if (node.kind === 'target') {
      return { kind: 'task', task: node.task };
    }
    const { boardId } = node.task;
    return groupByStatus(boardId, this.sources.tasks.list(boardId)).find(
      (group) => group.status === node.task.status,
    );
  }

  dispose(): void {
    this.subscriptions.forEach((sub) => sub.dispose());
    this.changeEmitter.dispose();
  }
}
