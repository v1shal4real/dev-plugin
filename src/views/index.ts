/**
 * Views
 *
 * Sidebar tree (TreeDataProvider), Jira-style task modal (webview), editor navigation and the suggestion diff viewer.
 */
import * as vscode from 'vscode';
import { VIEW_IDS } from '../constants';
import { TaskTreeProvider } from './taskTreeProvider';

export { TaskTreeProvider } from './taskTreeProvider';
export type { TaskTreeNode } from './taskTreeProvider';

export interface Views {
  taskTree: TaskTreeProvider;
}

/** Creates the sidebar views and ties their lifetime to the extension. */
export function registerViews(context: vscode.ExtensionContext): Views {
  const taskTree = new TaskTreeProvider();
  const taskTreeView = vscode.window.createTreeView(VIEW_IDS.tasks, {
    treeDataProvider: taskTree,
    showCollapseAll: true,
  });

  context.subscriptions.push(taskTree, taskTreeView);
  return { taskTree };
}
