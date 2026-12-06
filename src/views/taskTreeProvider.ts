import * as vscode from 'vscode';

/**
 * A node in the Tasks sidebar. Later milestones replace this with task,
 * target-file and chunk nodes; for now the tree is always empty.
 */
export type TaskTreeNode = vscode.TreeItem;

/**
 * Supplies the items shown in the Tasks sidebar view.
 * Call {@link TaskTreeProvider.refresh} whenever the underlying tasks change.
 */
export class TaskTreeProvider implements vscode.TreeDataProvider<TaskTreeNode>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<TaskTreeNode | undefined>();

  readonly onDidChangeTreeData = this.changeEmitter.event;

  /** Re-renders the whole tree. */
  refresh(): void {
    this.changeEmitter.fire(undefined);
  }

  getTreeItem(node: TaskTreeNode): vscode.TreeItem {
    return node;
  }

  getChildren(): TaskTreeNode[] {
    return [];
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}
