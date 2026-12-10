import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/**/*.test.js',
  // Open a folder, as a real user would, so workspace-scoped features (work boards) can run.
  workspaceFolder: './sample',
});
