import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@vscode/test-cli';

// The test window gets its own user settings, with VS Code's built-in chat,
// AI agent and MCP features turned off. They are not part of Task Mapper and,
// without a signed-in account, they fill the test output with errors.
// Turn them back on here when we test alongside them.
const userDataDir = join(import.meta.dirname, '.vscode-test', 'user-data-tests');
mkdirSync(join(userDataDir, 'User'), { recursive: true });
writeFileSync(
  join(userDataDir, 'User', 'settings.json'),
  JSON.stringify(
    {
      'chat.disableAIFeatures': true,
      'chat.mcp.enabled': false,
      'chat.mcp.discovery.enabled': false,
      'chat.mcp.autostart': 'never',
    },
    null,
    2,
  ),
);

export default defineConfig({
  files: 'out/test/**/*.test.js',
  // Open a folder, as a real user would, so workspace-scoped features (work boards) can run.
  workspaceFolder: './sample',
  launchArgs: [`--user-data-dir=${userDataDir}`],
});
