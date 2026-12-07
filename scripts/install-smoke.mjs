import process from 'node:process';
import console from 'node:console';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctc-install-smoke-'));
const repo = process.cwd();
function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout;
}
try {
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', root], repo))[0];
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  run('npm', ['install', '--no-audit', '--no-fund', path.join(root, packed.filename)]);
  const cli = path.join(root, 'node_modules/vectorctc/dist/index.js');
  const expected = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'))).version;
  for (const alias of ['ctc', 'vectorctc']) {
    assert.equal(run(path.join(root, 'node_modules/.bin', alias), ['--version']).trim(), expected);
    assert.match(run(path.join(root, 'node_modules/.bin', alias), ['--help']), /Usage:/);
  }
  fs.writeFileSync(path.join(root, 'ctc.config.json'), JSON.stringify({ version: 1, activeMilestone: { id: 'smoke', title: 'Smoke', allowedPaths: ['src/**'], status: 'active' } }));
  const client = new Client({ name: 'installed-package-smoke', version: '1.0.0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'serve'], cwd: root, env: { ...process.env, CTC_ROOT: root } }));
    assert.ok((await client.listTools()).tools.some(t => t.name === 'ctc_propose_write'));
    const result = await client.callTool({ name: 'ctc_propose_write', arguments: { projectRoot: root, path: 'src/ready.ts', content: 'export const ready = true;\n' } });
    assert.ok(!result.isError);
    const text = result.content.find(c => c.type === 'text').text;
    const payload = JSON.parse(text.slice(text.indexOf('{')));
    assert.equal(payload.evidence.verified, true);
    assert.equal(fs.readFileSync(path.join(root, 'src/ready.ts'), 'utf8'), 'export const ready = true;\n');
  } finally { await client.close(); }
  console.log(`Installed ${expected}: both CLI aliases, MCP discovery, gated write and evidence passed.`);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
