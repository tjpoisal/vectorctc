import process from 'node:process';
import console from 'node:console';
import { createHash, createHmac } from 'node:crypto';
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
  const packed = process.argv[2] ? { filename: path.resolve(process.argv[2]) } : JSON.parse(run('npm', ['pack', '--json', '--pack-destination', root], repo))[0];
  const artifact = path.isAbsolute(packed.filename) ? packed.filename : path.join(root, packed.filename);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  run('npm', ['install', '--no-audit', '--no-fund', artifact]);
  const cli = path.join(root, 'node_modules/vectorctc/dist/index.js');
  const expected = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'))).version;
  for (const alias of ['ctc', 'vectorctc']) {
    assert.equal(run(path.join(root, 'node_modules/.bin', alias), ['--version']).trim(), expected);
    assert.match(run(path.join(root, 'node_modules/.bin', alias), ['--help']), /Usage:/);
  }
  // The published 3.0.0 bin silently no-opped through the .bin symlink:
  // init through the symlink must actually write the starter config.
  const initRoot = path.join(root, 'init-check');
  fs.mkdirSync(initRoot, { recursive: true });
  assert.match(run(path.join(root, 'node_modules/.bin', 'ctc'), ['--root', initRoot, 'init']), /Wrote/);
  const starter = JSON.parse(fs.readFileSync(path.join(initRoot, 'ctc.config.json'), 'utf8'));
  assert.equal(starter.rules.naming.enabled, true);
  assert.equal(starter.rules.phantom.enabled, true);
  const consumer = path.join(root, 'consumer.mts');
  fs.writeFileSync(consumer, 'import { proposeWrite, buildProgram } from "vectorctc";\nconst result = proposeWrite({root:".",path:"src/example.ts",content:"export const ready = true;"});\nif (result.evidence) { const verified: true = result.evidence.verified; const hash: string = result.evidence.afterSha256; void verified; void hash; }\nvoid buildProgram;\n');
  run(process.execPath, [path.join(repo, 'node_modules/typescript/bin/tsc'), consumer, '--noEmit', '--skipLibCheck', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--target', 'ES2022', '--types', 'node', '--typeRoots', path.join(repo, 'node_modules/@types')]);
  fs.writeFileSync(path.join(root, 'ctc.config.json'), JSON.stringify({ version: 1, activeMilestone: { id: 'smoke', title: 'Smoke', allowedPaths: ['src/**'], status: 'active' }, lockedFiles: ['src/locked.ts'] }));
  const client = new Client({ name: 'installed-package-smoke', version: '1.0.0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'serve'], cwd: root, env: { ...process.env, CTC_ROOT: root, CTC_FINDINGS_LOG: "on", CTC_AUDIT_HMAC_KEY: "installed-smoke-only" } }));
    assert.ok((await client.listTools()).tools.some(t => t.name === 'ctc_propose_write'));
    const result = await client.callTool({ name: 'ctc_propose_write', arguments: { projectRoot: root, path: 'src/ready.ts', content: 'export const ready = true;\n' } });
    assert.ok(!result.isError);
    const text = result.content.find(c => c.type === 'text').text;
    const payload = JSON.parse(text.slice(text.indexOf('{')));
    assert.equal(payload.evidence.verified, true);
    assert.equal(fs.readFileSync(path.join(root, 'src/ready.ts'), 'utf8'), 'export const ready = true;\n');
    const initialHash = createHash('sha256').update(fs.readFileSync(path.join(root, 'src/ready.ts'))).digest('hex');
    assert.equal(payload.evidence.afterSha256, initialHash);
    const patched = await client.callTool({ name: 'ctc_propose_patch', arguments: { projectRoot: root, path: 'src/ready.ts', hunks: [{ search: 'ready = true', replace: 'ready = false' }] } });
    assert.ok(!patched.isError);
    const patchText = patched.content.find(c => c.type === 'text').text;
    const patchPayload = JSON.parse(patchText.slice(patchText.indexOf('{')));
    assert.equal(patchPayload.evidence.beforeSha256, initialHash);
    assert.equal(patchPayload.evidence.afterSha256, createHash('sha256').update(fs.readFileSync(path.join(root, 'src/ready.ts'))).digest('hex'));
    const read = await client.callTool({ name: 'ctc_read_file', arguments: { projectRoot: root, path: 'src/ready.ts' } });
    assert.ok(!read.isError);
    assert.match(read.content.find(c => c.type === 'text').text, /ready = false/);
    const denied = await client.callTool({ name: 'ctc_propose_write', arguments: { projectRoot: root, path: 'src/locked.ts', content: 'export const forbidden = true;\n' } });
    assert.equal(denied.isError, true);
    assert.equal(fs.existsSync(path.join(root, 'src/locked.ts')), false);
    const records = fs.readFileSync(path.join(root, '.ctc/findings.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const landed = records.filter(record => record.writeEvidence);
    assert.equal(landed.length, 2);
    for (const record of landed) {
      assert.match(record.planSha256, /^[a-f0-9]{64}$/);
      assert.equal(record.sig, createHmac('sha256', 'installed-smoke-only').update(record.hash).digest('hex'));
    }
    assert.equal(landed[1].writeEvidence.afterSha256, patchPayload.evidence.afterSha256);

  } finally { await client.close(); }
  console.log(`Installed ${expected}: both CLI aliases, consumer declarations, MCP discovery, gated write, patch, read, rejection and byte-hash evidence passed.`);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
