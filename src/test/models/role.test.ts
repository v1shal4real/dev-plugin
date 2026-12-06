import * as assert from 'assert';
import { isRole } from '../../models';

suite('Role model', () => {
  test('accepts known roles', () => {
    assert.strictEqual(isRole('leader'), true);
    assert.strictEqual(isRole('developer'), true);
  });

  test('rejects anything else', () => {
    assert.strictEqual(isRole('admin'), false);
    assert.strictEqual(isRole(''), false);
    assert.strictEqual(isRole(undefined), false);
  });
});
