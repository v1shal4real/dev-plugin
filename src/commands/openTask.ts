import * as vscode from 'vscode';
import { TASK_STATUS_LABELS } from '../models';
import type { Task } from '../models';
import type { BoardStore, TaskStore } from '../store';
import type { TaskModal } from '../views';
import { showQuickPick } from './quickPick';
import type { PickOne } from './quickPick';

export interface OpenTaskServices {
  boards: BoardStore;
  tasks: TaskStore;
  taskModal: TaskModal;
}

/** What the command may be called with: a task from the sidebar, a task ID, or nothing (asks). */
export type OpenTaskTarget = { kind: 'task'; task: Task } | string | undefined;

interface TaskItem extends vscode.QuickPickItem {
  task: Task;
}

/**
 * Opens a task in its Jira-style modal (spec: UC4). Clicking a task in the
 * sidebar passes the task; from the Command Palette it asks which task on the
 * active board. Resolves to true if a modal opened.
 */
export async function openTask(
  { boards, tasks, taskModal }: OpenTaskServices,
  target?: OpenTaskTarget,
  pick: PickOne = showQuickPick,
): Promise<boolean> {
  if (typeof target === 'object') {
    return showOrWarn(taskModal, target.task.boardId, target.task.id);
  }

  const board = boards.active();
  if (!board) {
    void vscode.window.showWarningMessage('Import tasks first: there is no work board yet.');
    return false;
  }
  if (typeof target === 'string') {
    return showOrWarn(taskModal, board.id, target);
  }

  const all = tasks.list(board.id);
  if (all.length === 0) {
    void vscode.window.showInformationMessage(`"${board.name}" has no tasks yet.`);
    return false;
  }
  const choice = await pick<TaskItem>(
    all.map((task) => ({
      task,
      label: task.title,
      description: `${task.id} · ${TASK_STATUS_LABELS[task.status]}`,
    })),
    {
      title: 'Open Task',
      placeHolder: `Choose a task on "${board.name}"`,
      matchOnDescription: true,
    },
  );
  return choice ? showOrWarn(taskModal, board.id, choice.task.id) : false;
}

function showOrWarn(taskModal: TaskModal, boardId: string, taskId: string): boolean {
  if (taskModal.show(boardId, taskId)) {
    return true;
  }
  void vscode.window.showWarningMessage(`Task ${taskId} is no longer on this board.`);
  return false;
}
