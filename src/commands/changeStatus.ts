import * as vscode from 'vscode';
import { getLogger } from '../logger';
import { TASK_STATUS_LABELS, TRANSITIONS } from '../models';
import type { Task, TransitionId } from '../models';
import type { BoardStore, TaskStore } from '../store';
import { showQuickPick } from './quickPick';
import type { PickOne } from './quickPick';

export interface ChangeStatusServices {
  boards: BoardStore;
  tasks: TaskStore;
}

/**
 * Which task to move: a task from the sidebar, a task on a given board (the
 * task modal), a task ID on the active board, or nothing (asks).
 */
export type ChangeStatusTarget =
  { kind: 'task'; task: Task } | { boardId: string; taskId: string } | string | undefined;

interface TaskItem extends vscode.QuickPickItem {
  task: Task;
}

/**
 * Moves a task along the workflow (spec: UC4, 1.12): Start Work, Submit for
 * Review, Approve or Request Changes. The sidebar and any open task modal
 * update by themselves. A task not in a status the move starts from is left
 * as it is, with a warning. Resolves to the updated task, or undefined if
 * nothing changed.
 */
export async function changeStatus(
  { boards, tasks }: ChangeStatusServices,
  transitionId: TransitionId,
  target?: ChangeStatusTarget,
  pick: PickOne = showQuickPick,
): Promise<Task | undefined> {
  const transition = TRANSITIONS[transitionId];
  const ref = await resolveTask({ boards, tasks }, transitionId, target, pick);
  if (!ref) {
    return undefined;
  }

  // Read again: the sidebar node or modal may show an older status.
  const task = tasks.get(ref.boardId, ref.taskId);
  if (!task) {
    void vscode.window.showWarningMessage(`Task ${ref.taskId} is no longer on this board.`);
    return undefined;
  }
  if (!transition.from.includes(task.status)) {
    void vscode.window.showWarningMessage(
      `Can't ${transition.label.toLowerCase()} "${task.title}": it is ${TASK_STATUS_LABELS[task.status]}.`,
    );
    return undefined;
  }

  const updated = await tasks.update(task.boardId, task.id, { status: transition.to });
  const message = `"${task.title}" moved from ${TASK_STATUS_LABELS[task.status]} to ${TASK_STATUS_LABELS[updated.status]}.`;
  getLogger().info(`${transition.label}: ${message}`);
  vscode.window.setStatusBarMessage(`$(check) ${message}`, 5000);
  return updated;
}

async function resolveTask(
  { boards, tasks }: ChangeStatusServices,
  transitionId: TransitionId,
  target: ChangeStatusTarget,
  pick: PickOne,
): Promise<{ boardId: string; taskId: string } | undefined> {
  if (typeof target === 'object') {
    return 'kind' in target ? { boardId: target.task.boardId, taskId: target.task.id } : target;
  }
  const board = boards.active();
  if (!board) {
    void vscode.window.showWarningMessage('Import tasks first: there is no work board yet.');
    return undefined;
  }
  if (typeof target === 'string') {
    return { boardId: board.id, taskId: target };
  }

  const transition = TRANSITIONS[transitionId];
  const ready = tasks.list(board.id).filter((task) => transition.from.includes(task.status));
  if (ready.length === 0) {
    void vscode.window.showInformationMessage(
      `No task on "${board.name}" can ${transition.label.toLowerCase()} right now.`,
    );
    return undefined;
  }
  const choice = await pick<TaskItem>(
    ready.map((task) => ({
      task,
      label: task.title,
      description: `${task.id} · ${TASK_STATUS_LABELS[task.status]}`,
    })),
    {
      title: transition.label,
      placeHolder: `Choose a task to move to ${TASK_STATUS_LABELS[transition.to]}`,
      matchOnDescription: true,
    },
  );
  return choice && { boardId: board.id, taskId: choice.task.id };
}
