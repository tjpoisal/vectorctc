import process from 'node:process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctc-editor-'));
const repo = process.cwd();
try {
  fs.mkdirSync(path.join(root, 'workspace/src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'workspace/ctc.config.json'), JSON.stringify({ version: 1, activeMilestone: { id: 'smoke', title: 'Smoke', allowedPaths: ['src/**'], status: 'active' }, restrictedCalls: [{ callPattern: 'eval', inPaths: ['**'], useInstead: 'JSON.parse' }] }));
  fs.writeFileSync(path.join(root, 'workspace/src/invalid.ts'), 'export const ready = true;\n');
  fs.mkdirSync(path.join(root, 'user/User'), { recursive: true });
  fs.writeFileSync(path.join(root, 'user/User/settings.json'), JSON.stringify({ 'update.mode': 'none', 'extensions.autoUpdate': false }));
  const requireExtension = createRequire(path.join(repo, 'integrations/vscode/package.json'));
  const executable = process.env.VSCODE_EXECUTABLE ?? (process.platform === 'darwin' && fs.existsSync('/Applications/Visual Studio Code.app/Contents/MacOS/Electron') ? '/Applications/Visual Studio Code.app/Contents/MacOS/Electron' : await requireExtension('@vscode/test-electron').downloadAndUnzipVSCode('1.105.1'));
  await requireExtension('@vscode/test-electron').runTests({
    vscodeExecutablePath: executable,
    extensionDevelopmentPath: path.join(repo, 'integrations/vscode'),
    extensionTestsPath: path.join(repo, 'integrations/vscode/test/host.cjs'),
    launchArgs: [path.join(root, 'workspace'), '--user-data-dir', path.join(root, 'user'), '--extensions-dir', path.join(root, 'extensions')],
    extensionTestsEnv: { CTC_TEST_NODE: process.execPath, CTC_TEST_CLI: path.join(repo, 'dist/index.js') },
  });
} finally { fs.rmSync(root, { recursive: true, force: true }); }
