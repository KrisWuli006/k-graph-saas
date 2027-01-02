import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { KGraphConfigStore } from '../host/config-store.js';
import { KGraphClient } from '../host/client.js';
import { createKGraphTools } from '../host/tools.js';

export const MCP_SERVER_NAME = 'k-graph-saas-mcp';
export const MCP_SERVER_VERSION = '0.2.0';
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];

const MUTATING_TOOLS = new Set(['kgraph_research_create', 'kgraph_frames']);

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function sanitizeErrorMessage(raw, credential) {
  let text = String(raw || 'Tool execution failed');
  if (credential && credential.length >= 6) {
    text = text.split(credential).join('[REDACTED]');
  }
  return text
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\byxkey_[A-Za-z0-9._-]+/g, '[REDACTED]');
}

/**
 * 构建标准 MCP (JSON-RPC 2.0) 消息处理器，直接复用 13 个 k-graph-saas 工具定义。
 * MCP 进程优先读取显式传入的 KGRAPH_* 环境变量，未提供时再回退到 $DSH_HOME/k-graph-saas.json。
 */
export function createMcpHandler({ configStore, client } = {}) {
  const store = configStore || client?.configStore || new KGraphConfigStore({}, { envOverridesPersisted: true });
  const apiClient = client || new KGraphClient(store);
  const tools = createKGraphTools(apiClient);
  const toolMap = new Map(tools.map((tool) => [tool.name, tool]));

  const toolDescriptors = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters,
    annotations: {
      readOnlyHint: !MUTATING_TOOLS.has(tool.name),
      destructiveHint: false,
      openWorldHint: tool.name === 'kgraph_research_create',
    },
  }));

  return async function handleMessage(message, signal) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return jsonRpcError(null, -32600, 'Invalid Request: expected JSON-RPC object');
    }
    const { jsonrpc, id, method, params } = message;
    if (jsonrpc !== '2.0' || typeof method !== 'string' || !method) {
      return jsonRpcError(id ?? null, -32600, 'Invalid Request: jsonrpc 2.0 and string method are required');
    }

    // JSON-RPC 通知没有 id，按协议规范不回写响应。
    const isNotification = id === undefined;
    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return null;
    }

    if (method === 'initialize') {
      const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return isNotification
        ? null
        : jsonRpcResult(id, {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
            instructions:
              'k-graph-saas knowledge graph & research MCP server. Start with kgraph_list_kbs to discover accessible kb_id values, then query subgraphs, 1-8 hop evidence paths, GraphRAG insights, LightRAG dual retrieval, or Graphiti temporal evolution.',
          });
    }

    if (method === 'ping') {
      return isNotification ? null : jsonRpcResult(id, {});
    }

    if (method === 'tools/list') {
      return isNotification ? null : jsonRpcResult(id, { tools: toolDescriptors });
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const args = params?.arguments ?? {};
      if (typeof toolName !== 'string' || !toolMap.has(toolName)) {
        return isNotification ? null : jsonRpcError(id, -32602, `Unknown tool: ${String(toolName || '')}`);
      }
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        return isNotification ? null : jsonRpcError(id, -32602, 'Tool arguments must be a JSON object');
      }
      const tool = toolMap.get(toolName);
      const required = Array.isArray(tool.parameters?.required) ? tool.parameters.required : [];
      const properties = tool.parameters?.properties || {};
      const unknown = Object.keys(args).filter((field) => !Object.prototype.hasOwnProperty.call(properties, field));
      if (unknown.length && tool.parameters?.additionalProperties === false) {
        return isNotification ? null : jsonRpcError(id, -32602, `Unknown argument "${unknown[0]}" for ${toolName}`);
      }
      for (const field of required) {
        const value = args[field];
        const expectedType = properties[field]?.type;
        if (value === undefined || value === null) {
          return isNotification ? null : jsonRpcError(id, -32602, `Missing required argument "${field}" for ${toolName}`);
        }
        if (expectedType === 'string' && (typeof value !== 'string' || !value.trim())) {
          return isNotification
            ? null
            : jsonRpcError(id, -32602, `Argument "${field}" for ${toolName} must be a non-empty string`);
        }
      }

      try {
        const rawResult = await tool.execute(args, { signal });
        const text = typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult ?? '');
        return isNotification
          ? null
          : jsonRpcResult(id, {
              content: [{ type: 'text', text }],
              isError: false,
            });
      } catch (error) {
        const credential = store.getResolved?.().credential || '';
        const safeMessage = sanitizeErrorMessage(error?.message || error, credential);
        return isNotification
          ? null
          : jsonRpcResult(id, {
              content: [{ type: 'text', text: safeMessage }],
              isError: true,
            });
      }
    }

    return isNotification ? null : jsonRpcError(id, -32601, `Method not found: ${method}`);
  };
}

/**
 * 在 stdio 传输上启动标准 MCP Server，逐行读取 JSON-RPC 2.0 消息并按序回写响应。
 */
export function startStdioMcpServer({
  input = process.stdin,
  output = process.stdout,
  configStore,
  client,
  handler,
} = {}) {
  const store = configStore || client?.configStore || new KGraphConfigStore({}, { envOverridesPersisted: true });
  const handleMessage = handler || createMcpHandler({ configStore: store, client });
  const abortController = new AbortController();
  const rl = createInterface({ input, crlfDelay: Infinity });

  let queue = Promise.resolve();
  const writeResponse = (payload) => {
    if (payload && !output.destroyed) {
      output.write(`${JSON.stringify(payload)}\n`);
    }
  };

  rl.on('line', (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    queue = queue.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        writeResponse(jsonRpcError(null, -32700, 'Parse error: invalid JSON'));
        return;
      }
      try {
        const response = await handleMessage(parsed, abortController.signal);
        writeResponse(response);
      } catch (error) {
        if (parsed && typeof parsed === 'object' && parsed.id !== undefined) {
          const credential = store.getResolved?.().credential || '';
          const safeMessage = sanitizeErrorMessage(error?.message || error, credential);
          writeResponse(jsonRpcError(parsed.id, -32603, safeMessage));
        }
      }
    });
  });

  const closed = new Promise((resolve) => {
    rl.once('close', () => {
      queue.then(resolve, resolve);
    });
  });

  return {
    closed,
    close() {
      abortController.abort();
      rl.close();
    },
  };
}

/** 通过 realpath 判断是否作为主程序运行，兼容 npm/pnpm bin 软链与跨平台路径。 */
function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  const server = startStdioMcpServer();
  const shutdown = () => server.close();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
