/**
 * Views
 *
 * Sidebar tree (TreeDataProvider), Jira-style task modal (webview), editor navigation and the suggestion diff viewer.
 */
import * as vscode from 'vscode';
import { VIEW_IDS } from '../constants';
import { TaskTreeProvider } from './taskTreeProvider';
import type { TaskTreeSources } from './taskTreeProvider';

export { TaskTreeProvider, groupByStatus, statusIcon } from './taskTreeProvider';
export type { StatusNode, TaskNode, TaskTreeNode, TaskTreeSources } from './taskTreeProvider';

export interface Views {
  taskTree: TaskTreeProvider;
}

/** Creates the sidebar views and ties their lifetime to the extension. */
export function registerViews(context: vscode.ExtensionContext, sources: TaskTreeSources): Views {
  const taskTree = new TaskTreeProvider(sources);
  const taskTreeView = vscode.window.createTreeView(VIEW_IDS.tasks, {
    treeDataProvider: taskTree,
    showCollapseAll: true,
  });

  // Shows the active board's name beside the view title.
  const showBoardName = () => {
    taskTreeView.description = sources.boards.active()?.name;
  };
  showBoardName();

  context.subscriptions.push(taskTree, taskTreeView, sources.boards.onDidChange(showBoardName));
  return { taskTree };
}
