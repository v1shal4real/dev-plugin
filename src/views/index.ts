/**
 * Views
 *
 * Sidebar tree (TreeDataProvider), Jira-style task modal (webview), editor navigation and the suggestion diff viewer.
 */
import * as vscode from 'vscode';
import { VIEW_IDS } from '../constants';
import { TaskModal } from './taskModal';
import type { TaskModalSources } from './taskModal';
import { TaskTreeProvider } from './taskTreeProvider';

export { TASK_MODAL_VIEW_TYPE, TaskModal } from './taskModal';
export type { OpenTargetArgs, RunCommand, TaskModalSources } from './taskModal';
export { describeChunk, escapeHtml, parseModalMessage, renderTaskModal } from './taskModalHtml';
export type { TaskModalMessage, TaskModalModel } from './taskModalHtml';
export { TaskTreeProvider, groupByStatus, statusIcon } from './taskTreeProvider';
export type { StatusNode, TaskNode, TaskTreeNode, TaskTreeSources } from './taskTreeProvider';

export interface Views {
  taskTree: TaskTreeProvider;
  taskModal: TaskModal;
}

/** Creates the sidebar and the task modals, and ties their lifetime to the extension. */
export function registerViews(context: vscode.ExtensionContext, sources: TaskModalSources): Views {
  const taskTree = new TaskTreeProvider(sources);
  const taskModal = new TaskModal(sources, context.extensionUri);
  const taskTreeView = vscode.window.createTreeView(VIEW_IDS.tasks, {
    treeDataProvider: taskTree,
    showCollapseAll: true,
  });

  // Shows the active board's name beside the view title.
  const showBoardName = () => {
    taskTreeView.description = sources.boards.active()?.name;
  };
  showBoardName();

  context.subscriptions.push(
    taskTree,
    taskTreeView,
    taskModal,
    sources.boards.onDidChange(showBoardName),
  );
  return { taskTree, taskModal };
}
