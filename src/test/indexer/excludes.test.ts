import * as assert from 'assert';
import { fileExclusion, folderExclusion, isSecretFile, looksBinary } from '../../indexer';

suite('Index excludes', () => {
  test('secret files are recognised by name', () => {
    for (const name of [
      '.env',
      '.env.local',
      '.ENV.production',
      'server.pem',
      'tls.key',
      'id_rsa',
      'id_ed25519.pub',
      'credentials',
      'credentials.json',
      'aws.credentials',
      'secrets.yaml',
      '.npmrc',
      '.netrc',
      'service-account-prod.json',
    ]) {
      assert.ok(isSecretFile(name), name);
    }
    for (const name of ['environment.ts', 'env.ts', 'keyboard.ts', 'monkey.ts', 'secretary.md']) {
      assert.ok(!isSecretFile(name), name);
    }
  });

  test('files are excluded by name, secrets first', () => {
    assert.strictEqual(fileExclusion('.env'), 'secret');
    assert.strictEqual(fileExclusion('yarn.lock'), 'excluded');
    assert.strictEqual(fileExclusion('Cargo.lock'), 'excluded');
    assert.strictEqual(fileExclusion('app.min.js'), 'excluded');
    assert.strictEqual(fileExclusion('photo.JPG'), 'binary');
    assert.strictEqual(fileExclusion('app.ts'), undefined);
    assert.strictEqual(fileExclusion('Makefile'), undefined);
  });

  test('dependency and build folders are never walked', () => {
    for (const name of ['node_modules', '.git', 'dist', 'build', '__pycache__']) {
      assert.strictEqual(folderExclusion(name), 'excluded', name);
    }
    assert.strictEqual(folderExclusion('src'), undefined);
    assert.strictEqual(folderExclusion('builder'), undefined);
  });

  test('a null byte in the first 8 KB means binary', () => {
    assert.ok(looksBinary(new Uint8Array([1, 0, 2])));
    assert.ok(!looksBinary(new TextEncoder().encode('plain text')));
    const late = new Uint8Array(9000).fill(65);
    late[8500] = 0;
    assert.ok(!looksBinary(late));
  });
});
