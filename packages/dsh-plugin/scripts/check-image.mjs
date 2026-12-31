// 用真实容器验证 stdio 帧、协议版本和工具清单，不连接后端或读取用户配置。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const image = process.argv[2];
assert.ok(image, '用法：node scripts/check-image.mjs <image>');
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const requests = [
  { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } },
  { method: 'notifications/initialized' },
  { id: 2, method: 'tools/list' },
  { id: 3, method: 'unknown' },
];
const input = requests.map((request) => JSON.stringify({ jsonrpc: '2.0', ...request })).join('\n') + '\n';
const stdout = execFileSync('docker', ['run', '--rm', '-i', '--network=none', '--read-only', image], {
  input, encoding: 'utf8', timeout: 30000,
});
const responses = stdout.trim().split('\n').map((line) => JSON.parse(line));
assert.deepEqual(responses.map((r) => r.id), [1, 2, 3]);
const [init, list, unknown] = responses;
assert.deepEqual(init.result.serverInfo, { name: 'k-graph-saas-mcp', version });
assert.equal(init.result.protocolVersion, '2025-03-26');
const names = new Set(list.result.tools.map((t) => t.name));
assert.equal(names.size, 13);
assert.ok(names.has('kgraph_subgraph') && names.has('kgraph_dual_retrieve'));
assert.equal(unknown.error.code, -32601);
console.log(image, version, 'MCP stdio OK; tools:', names.size);
