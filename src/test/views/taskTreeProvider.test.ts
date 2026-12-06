import * as assert from 'assert';
import { TaskTreeProvider } from '../../views';

suite('TaskTreeProvider', () => {
  test('has no items yet', () => {
    const provider = new TaskTreeProvider();
    assert.deepStrictEqual(provider.getChildren(), []);
    provider.dispose();
  });

  test('refresh notifies the tree view', () => {
    const provider = new TaskTreeProvider();
    let fired = 0;
    const sub = provider.onDidChangeTreeData(() => fired++);

    provider.refresh();

    assert.strictEqual(fired, 1);
    sub.dispose();
    provider.dispose();
  });
});
