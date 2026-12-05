import process from 'node:process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctc-editor-'));
const repo = process.cwd();
try {
  fs.mkdirSync(path.join(root, 'workspace/src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'workspace/ctc.config.json'), JSON.stringify({ version: 1, activeMilestone: { id: 'smoke', title: 'Smoke', allowedPaths: ['src/**'], status: 'active' }, restrictedCalls: [{ callPattern: 'eval', inPaths: ['**'], useInstead: 'JSON.parse' }] }));
  fs.writeFileSync(path.join(root, 'workspace/src/invalid.ts'), 'export function unsafe(input: string): unknown { return eval(input); }\n');
  fs.mkdirSync(path.join(root, 'user/User'), { recursive: true });
  fs.writeFileSync(path.join(root, 'user/User/settings.json'), JSON.stringify({ 'update.mode': 'none', 'extensions.autoUpdate': false }));
  const requireExtension = createRequire(path.join(repo, 'integrations/vscode/package.json'));
  const executable = process.env.VSCODE_EXECUTABLE ?? (process.platform === 'darwin' && fs.existsSync('/Applications/Visual Studio Code.app/Contents/MacOS/Electron') ? '/Applications/Visual Studio Code.app/Contents/MacOS/Electron' : await requireExtension('@vscode/test-electron').downloadAndUnzipVSCode('1.105.1'));
  const result = spawnSync(executable, [path.join(root, 'workspace'), '--user-data-dir', path.join(root, 'user'), '--extensions-dir', path.join(root, 'extensions'), '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--no-sandbox', `--extensionDevelopmentPath=${path.join(repo, 'integrations/vscode')}`, `--extensionTestsPath=${path.join(repo, 'integrations/vscode/test/host.cjs')}`], { env: { ...process.env, VSCODE_CLI: '1', CTC_TEST_NODE: process.execPath, CTC_TEST_CLI: path.join(repo, 'dist/index.js') }, encoding: 'utf8', timeout: 120000 });
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`VS Code host exited ${result.status}`);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
