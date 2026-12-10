import * as vscode from 'vscode';
import { getLogger } from '../logger';
import type { WorkBoard } from '../models';
import { isLeader } from '../settings';
import type { BoardStore, TaskStore } from '../store';
import { showQuickPick } from './quickPick';
import type { PickOne } from './quickPick';

export interface SwitchBoardServices {
  boards: BoardStore;
  tasks: TaskStore;
}

interface BoardItem extends vscode.QuickPickItem {
  board: WorkBoard;
}

function taskCount(n: number): string {
  return `${n} ${n === 1 ? 'task' : 'tasks'}`;
}

/**
 * Lets the user choose which work board is active: the one imports go into and
 * the sidebar shows. Newest boards are listed first.
 * Resolves to the chosen board, or undefined if nothing changed.
 */
export async function switchBoard(
  { boards, tasks }: SwitchBoardServices,
  pick: PickOne = showQuickPick,
): Promise<WorkBoard | undefined> {
  const all = boards.list();
  if (all.length === 0) {
    void vscode.window.showInformationMessage(
      isLeader()
        ? 'There are no work boards yet. Run "Task Mapper: Create Board" to make one.'
        : 'There are no work boards yet. Ask your team lead to create one.',
    );
    return undefined;
  }

  const activeId = boards.active()?.id;
  const items: BoardItem[] = [...all].reverse().map((board) => ({
    board,
    label: board.name,
    description: [
      taskCount(tasks.list(board.id).length),
      board.id === activeId ? 'active' : undefined,
    ]
      .filter(Boolean)
      .join(' · '),
    detail: `Created by ${board.createdBy} on ${board.createdAt.slice(0, 10)}`,
  }));

  const choice = await pick(items, {
    title: 'Switch Board',
    placeHolder: 'Choose the work board to show and import into',
    matchOnDescription: true,
  });
  if (!choice || choice.board.id === activeId) {
    return undefined;
  }

  const board = await boards.setActive(choice.board.id);
  const message = `Switched to "${board.name}" (${taskCount(tasks.list(board.id).length)}).`;
  getLogger().info(message);
  void vscode.window.showInformationMessage(message);
  return board;
}
