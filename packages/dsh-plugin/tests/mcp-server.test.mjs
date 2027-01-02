import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { KGraphConfigStore } from '../src/host/config-store.js';
import { KGraphClient } from '../src/host/client.js';
import { createMcpHandler, startStdioMcpServer } from '../src/mcp/stdio-server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

function makeMockFetch(seenAuth) {
  return async (url, init = {}) => {
    seenAuth.push({ url, auth: init.headers?.authorization || '' });
    const parsed = new URL(url);
    const json = (status, data) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json' },
      });

    if (parsed.pathname === '/api/graph/list') {
      return json(200, { success: true, data: [{ id: 'kb_food', name: '食品溯源库', type: 'milvus' }] });
    }
    if (parsed.pathname === '/api/knowledge/research/alerts') {
      return json(200, { kb_food: 1 });
    }
    if (parsed.pathname === '/api/graph/dual-retrieve') {
      const body = JSON.parse(init.body || '{}');
      return json(200, {
        query: body.query,
        mode: body.mode,
        fused_entities: [{ id: 'e1', name: '青禾牧场', channels: ['local', 'global'] }],
      });
    }
    if (parsed.pathname === '/api/graph/insights' && parsed.searchParams.get('kb_id') === 'kb_denied') {
      return json(403, { detail: 'Forbidden for yxkey_standalone_leak_777 and Bearer yxkey_mcp_secret_999' });
    }
    return json(404, { detail: 'not found' });
  };
}

test('MCP handler negotiates initialize, lists all 13 tools, and executes tool calls with server-side auth', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kgraph-mcp-'));
  try {
    const seenAuth = [];
    const store = new KGraphConfigStore(
      { baseUrl: 'http://kgraph.local', apiKey: 'yxkey_mcp_secret_999' },
      { configFile: join(dir, 'cfg.json'), env: {}, envOverridesPersisted: true },
    );
    const client = new KGraphClient(store, { fetch: makeMockFetch(seenAuth) });
    const handle = createMcpHandler({ client });

    const initRes = await handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'agno', version: '1.0' } },
    });
    assert.equal(initRes.result.protocolVersion, '2024-11-05');
    assert.equal(initRes.result.serverInfo.name, 'k-graph-saas-mcp');

    const notifRes = await handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notifRes, null);

    const listRes = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(listRes.result.tools.length, 13);
    const dualTool = listRes.result.tools.find((t) => t.name === 'kgraph_dual_retrieve');
    assert.equal(dualTool.annotations.readOnlyHint, true);
    assert.deepEqual(dualTool.inputSchema.required, ['kb_id', 'query']);
    const createTool = listRes.result.tools.find((t) => t.name === 'kgraph_research_create');
    assert.equal(createTool.annotations.readOnlyHint, false);

    const callRes = await handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'kgraph_dual_retrieve', arguments: { kb_id: 'kb_food', query: '青禾牧场' } },
    });
    assert.equal(callRes.result.isError, false);
    const payload = JSON.parse(callRes.result.content[0].text);
    assert.equal(payload.fused_entities[0].name, '青禾牧场');
    assert.equal(seenAuth.at(-1).auth, 'Bearer yxkey_mcp_secret_999');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP envOverridesPersisted honors explicit env vars over disk file and falls back when env is unset', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kgraph-mcp-env-'));
  try {
    const cfgFile = join(dir, 'k-graph-saas.json');
    const writer = new KGraphConfigStore({}, { configFile: cfgFile, env: {} });
    writer.update({ baseUrl: 'http://disk.local:5050', apiKey: 'yxkey_disk_tenant_a' });

    // Explicit env overrides disk config for per-agent MCP isolation
    const envStore = new KGraphConfigStore({}, {
      configFile: cfgFile,
      env: { KGRAPH_API_URL: 'http://env.local:6060', KGRAPH_API_KEY: 'yxkey_env_tenant_b' },
      envOverridesPersisted: true,
    });
    assert.equal(envStore.getResolved().baseUrl, 'http://env.local:6060');
    assert.equal(envStore.getResolved().credential, 'yxkey_env_tenant_b');

    // Unset env falls back to persisted disk config
    const fallbackStore = new KGraphConfigStore({}, {
      configFile: cfgFile,
      env: {},
      envOverridesPersisted: true,
    });
    assert.equal(fallbackStore.getResolved().baseUrl, 'http://disk.local:5050');
    assert.equal(fallbackStore.getResolved().credential, 'yxkey_disk_tenant_a');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP handler rejects invalid requests, whitespace args, and redacts all credential forms on upstream errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kgraph-mcp-neg-'));
  try {
    const store = new KGraphConfigStore(
      { baseUrl: 'http://kgraph.local', apiKey: 'yxkey_mcp_secret_999' },
      { configFile: join(dir, 'cfg.json'), env: {}, envOverridesPersisted: true },
    );
    const client = new KGraphClient(store, { fetch: makeMockFetch([]) });
    const handle = createMcpHandler({ client });

    assert.equal((await handle({ jsonrpc: '1.0', id: 1, method: 'ping' })).error.code, -32600);
    assert.equal((await handle({ jsonrpc: '2.0', id: 2, method: 'resources/list' })).error.code, -32601);
    assert.equal(
      (await handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'kgraph_unknown', arguments: {} } })).error.code,
      -32602,
    );
    assert.equal(
      (await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'kgraph_dual_retrieve', arguments: { kb_id: 'kb_food', query: '   ' } } })).error.code,
      -32602,
    );
    assert.equal(
      (await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'kgraph_dual_retrieve', arguments: { kb_id: 123, query: 'q' } } })).error.code,
      -32602,
    );

    const denied = await handle({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'kgraph_insights', arguments: { kb_id: 'kb_denied' } },
    });
    assert.equal(denied.result.isError, true);
    assert.ok(!denied.result.content[0].text.includes('yxkey_mcp_secret_999'));
    assert.ok(!denied.result.content[0].text.includes('yxkey_standalone_leak_777'));
    assert.match(denied.result.content[0].text, /\[REDACTED\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stdio transport recovers from malformed JSON and unexpected handler errors without wedging queue', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', (c) => chunks.push(c.toString('utf8')));

  let callIndex = 0;
  const server = startStdioMcpServer({
    input,
    output,
    handler: async (msg) => {
      callIndex += 1;
      if (callIndex === 1) throw new Error('unexpected crash with yxkey_boom_12345');
      return { jsonrpc: '2.0', id: msg.id, result: { alive: true } };
    },
  });
  input.write('{bad json\n');
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'ping' })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'ping' })}\n`);
  input.end();
  await server.closed;

  const lines = chunks.join('').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].error.code, -32700);
  assert.equal(lines[1].id, 10);
  assert.equal(lines[1].error.code, -32603);
  assert.ok(!lines[1].error.message.includes('yxkey_boom_12345'));
  assert.deepEqual(lines[2], { jsonrpc: '2.0', id: 11, result: { alive: true } });
});

test('built lib/mcp.js works directly and through a bin symlink with isolated DSH_HOME', async () => {
  const mcpBin = join(pkgRoot, 'lib/mcp.js');
  assert.ok(existsSync(mcpBin), 'Run `npm run build` before testing built MCP binary');

  const dir = mkdtempSync(join(tmpdir(), 'kgraph-mcp-bin-'));
  try {
    const binLink = join(dir, 'k-graph-saas-mcp');
    symlinkSync(mcpBin, binLink);

    for (const target of [mcpBin, binLink]) {
      const child = spawn(process.execPath, [target], {
        env: {
          PATH: process.env.PATH || '',
          DSH_HOME: join(dir, 'empty-dsh'),
          KGRAPH_API_URL: 'http://127.0.0.1:5050',
          KGRAPH_API_KEY: '',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
      child.stdin.end();

      const exitCode = await new Promise((resolveExit) => child.once('close', resolveExit));
      assert.equal(exitCode, 0, stderr);
      const responses = stdout.trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(responses.length, 2, `Expected 2 MCP responses for ${target}`);
      assert.equal(responses[0].result.protocolVersion, '2025-03-26');
      assert.equal(responses[1].result.tools.length, 13);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('dual retrieval keeps historical and live queries separate on the wire', async () => {
  const requests = [];
  const configStore = { getResolved: () => ({ baseUrl: 'http://fixture', timeoutMs: 1000 }) };
  const client = new KGraphClient(configStore, {
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return Response.json({ evidence: [{ chunk_id: 'c1' }] });
    },
  });
  const handle = createMcpHandler({ client });
  const call = (extra) => handle({
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: { name: 'kgraph_dual_retrieve', arguments: { kb_id: 'kb', query: '站点', ...extra } },
  });
  const stamp = '2026-12-01T11:30:00+08:00';
  const live = await call({ evidence_top_k: 4 });
  assert.equal(JSON.parse(live.result.content[0].text).evidence[0].chunk_id, 'c1');
  await call({ as_of: stamp });
  await call({});
  assert.equal(requests[0].evidence_top_k, 4);
  assert.equal(requests[1].as_of, stamp);
  assert.ok(!('evidence_top_k' in requests[1]));
  assert.ok(!('as_of' in requests[2]) && !('evidence_top_k' in requests[2]));
  for (const invalid of [{ as_of: null }, { as_of: stamp, evidence_top_k: 1 }, { evidence_top_k: '3' }, { evidence_top_k: 21 }, { asOf: stamp }]) {
    const response = await call(invalid);
    assert.ok(response.error || response.result?.isError);
  }
  assert.equal(requests.length, 3);
});
