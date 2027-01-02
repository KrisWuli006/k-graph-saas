#!/usr/bin/env node
// Built from packages/dsh-plugin/src/mcp/stdio-server.js — do not edit directly.

// src/mcp/stdio-server.js
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// src/host/config-store.js
import { chmodSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
var DEFAULT_BASE_URL = "http://127.0.0.1:5050";
var DEFAULT_TIMEOUT_MS = 3e4;
function normalizeBaseUrl(raw) {
  const input = String(raw || "").trim();
  if (!input) {
    throw new Error("k-graph-saas baseUrl cannot be empty");
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(`Invalid k-graph-saas baseUrl: ${input}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("k-graph-saas baseUrl must use http:// or https://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("k-graph-saas baseUrl must not embed credentials");
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}
function maskSecret(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (text.length <= 16) return "\u2022\u2022\u2022\u2022\u2022\u2022";
  return `${text.slice(0, 6)}\u2022\u2022\u2022\u2022${text.slice(-4)}`;
}
function resolveConfigFilePath(overridePath) {
  if (overridePath) return overridePath;
  const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
  return join(dshHome, "k-graph-saas.json");
}
var KGraphConfigStore = class {
  constructor(pluginConfig = {}, options = {}) {
    this.pluginConfig = pluginConfig && typeof pluginConfig === "object" ? pluginConfig : {};
    this.configFile = resolveConfigFilePath(options.configFile);
    this.env = options.env || process.env;
    this.envOverridesPersisted = Boolean(options.envOverridesPersisted);
    this.persisted = this._readDisk();
  }
  _readDisk() {
    try {
      if (!existsSync(this.configFile)) return {};
      const parsed = JSON.parse(readFileSync(this.configFile, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  _writeDisk(next) {
    mkdirSync(dirname(this.configFile), { recursive: true, mode: 448 });
    writeFileSync(this.configFile, `${JSON.stringify(next, null, 2)}
`, { encoding: "utf8", mode: 384 });
    try {
      chmodSync(this.configFile, 384);
    } catch {
    }
    this.persisted = next;
  }
  getResolved() {
    const envUrl = String(this.env.KGRAPH_API_URL || "").trim();
    const rawUrl = this.envOverridesPersisted ? envUrl || this.persisted.baseUrl || this.pluginConfig.baseUrl || DEFAULT_BASE_URL : this.persisted.baseUrl || envUrl || this.pluginConfig.baseUrl || DEFAULT_BASE_URL;
    let baseUrl = DEFAULT_BASE_URL;
    try {
      baseUrl = normalizeBaseUrl(rawUrl);
    } catch {
      baseUrl = DEFAULT_BASE_URL;
    }
    const envApiKey = String(this.env.KGRAPH_API_KEY || "").trim();
    const envToken = String(this.env.KGRAPH_TOKEN || "").trim();
    const hasEnvAuth = Boolean(envApiKey || envToken);
    const hasPersistedAuth = Boolean(this.persisted.apiKey || this.persisted.token);
    let apiKey = "";
    let token = "";
    if (this.envOverridesPersisted && hasEnvAuth) {
      apiKey = envApiKey;
      token = envApiKey ? "" : envToken;
    } else if (hasPersistedAuth) {
      apiKey = String(this.persisted.apiKey || "").trim();
      token = String(this.persisted.token || "").trim();
    } else {
      apiKey = String(envApiKey || this.pluginConfig.apiKey || "").trim();
      token = String(envToken || this.pluginConfig.token || "").trim();
    }
    const rawTimeout = Number(this.persisted.timeoutMs ?? this.pluginConfig.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 1e3 && rawTimeout <= 12e4 ? Math.round(rawTimeout) : DEFAULT_TIMEOUT_MS;
    const credential = apiKey || token;
    const authMode = apiKey ? "api_key" : token ? "jwt" : "none";
    return {
      baseUrl,
      apiKey,
      token,
      credential,
      authMode,
      timeoutMs,
      username: String(this.persisted.username || "")
    };
  }
  /**
   * Public browser-safe snapshot: never leaks raw secrets.
   */
  getPublicSnapshot() {
    const resolved = this.getResolved();
    return {
      baseUrl: resolved.baseUrl,
      authMode: resolved.authMode,
      hasCredentials: Boolean(resolved.credential),
      maskedCredential: maskSecret(resolved.credential),
      username: resolved.username,
      timeoutMs: resolved.timeoutMs
    };
  }
  /**
   * Persist updated connection settings. Passing empty string for apiKey/token clears it;
   * omitting a field keeps its current stored value.
   */
  update(patch = {}) {
    const next = { ...this.persisted };
    if (patch.baseUrl !== void 0) {
      next.baseUrl = normalizeBaseUrl(patch.baseUrl);
    }
    if (patch.apiKey !== void 0) {
      const cleaned = String(patch.apiKey || "").trim();
      if (cleaned) {
        next.apiKey = cleaned;
        delete next.token;
      } else {
        delete next.apiKey;
      }
    }
    if (patch.token !== void 0) {
      const cleaned = String(patch.token || "").trim();
      if (cleaned) {
        next.token = cleaned;
        delete next.apiKey;
      } else {
        delete next.token;
      }
    }
    if (patch.username !== void 0) {
      next.username = String(patch.username || "").trim();
    }
    if (patch.timeoutMs !== void 0) {
      const t = Number(patch.timeoutMs);
      if (!Number.isFinite(t) || t < 1e3 || t > 12e4) {
        throw new Error("timeoutMs must be between 1000 and 120000");
      }
      next.timeoutMs = Math.round(t);
    }
    this._writeDisk(next);
    return this.getPublicSnapshot();
  }
};

// src/host/client.js
var KGraphHttpError = class extends Error {
  constructor(status, message, body = null) {
    super(message);
    this.name = "KGraphHttpError";
    this.status = status;
    this.body = body;
  }
};
var KGraphClient = class {
  constructor(configStore, options = {}) {
    this.configStore = configStore;
    this.fetchImpl = options.fetch || globalThis.fetch;
  }
  _buildUrl(apiPath, query = void 0) {
    const { baseUrl } = this.configStore.getResolved();
    const normalizedPath = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;
    const url = new URL(`${baseUrl}${normalizedPath}`);
    if (query && typeof query === "object") {
      for (const [k, v] of Object.entries(query)) {
        if (v !== void 0 && v !== null && v !== "") {
          url.searchParams.set(k, String(v));
        }
      }
    }
    return url.toString();
  }
  async request(apiPath, options = {}) {
    const { credential, timeoutMs } = this.configStore.getResolved();
    const url = this._buildUrl(apiPath, options.query);
    const method = (options.method || "GET").toUpperCase();
    const headers = {
      accept: options.accept || "application/json, text/plain, text/markdown, text/html",
      ...options.headers || {}
    };
    if (credential && !options.anonymous) {
      headers.authorization = `Bearer ${credential}`;
    }
    let body;
    if (options.body !== void 0 && options.body !== null) {
      if (typeof options.body === "string" || options.body instanceof URLSearchParams) {
        body = options.body;
      } else {
        headers["content-type"] = headers["content-type"] || "application/json";
        body = JSON.stringify(options.body);
      }
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("k-graph-saas request timed out")), timeoutMs);
    const onExternalAbort = () => controller.abort(options.signal?.reason);
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        throw new Error("Request aborted");
      }
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    let response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body,
        signal: controller.signal
      });
    } catch (error) {
      throw new KGraphHttpError(502, `Unable to reach k-graph-saas backend (${url}): ${error?.message || error}`);
    } finally {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener("abort", onExternalAbort);
      }
    }
    const contentType = response.headers.get("content-type") || "";
    const text = await response.text();
    let parsed = text;
    if (contentType.includes("application/json")) {
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      const detail = typeof parsed === "object" && parsed !== null ? parsed.detail || parsed.message || JSON.stringify(parsed) : text || response.statusText;
      throw new KGraphHttpError(response.status, `k-graph-saas ${response.status}: ${detail}`, parsed);
    }
    return {
      status: response.status,
      contentType,
      contentDisposition: response.headers.get("content-disposition") || "",
      data: parsed,
      rawText: text
    };
  }
  /**
   * Exchange username & password for a JWT access token via /api/auth/token
   * and store it securely in the Host config store.
   * Only persists `overrideBaseUrl` once login succeeds.
   */
  async loginWithPassword(username, password, overrideBaseUrl = void 0) {
    const prevSnapshot = this.configStore.getResolved();
    const targetBase = overrideBaseUrl ? overrideBaseUrl.replace(/\/+$/, "") : prevSnapshot.baseUrl;
    const form = new URLSearchParams();
    form.set("username", String(username || "").trim());
    form.set("password", String(password || ""));
    const url = `${targetBase}/api/auth/token`;
    let response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded"
        },
        body: form
      });
    } catch (error) {
      throw new KGraphHttpError(502, `Unable to reach k-graph-saas backend (${url}): ${error?.message || error}`);
    }
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
    if (!response.ok) {
      throw new KGraphHttpError(response.status, `k-graph-saas ${response.status}: ${data.detail || response.statusText}`, data);
    }
    const token = data?.access_token;
    if (!token) {
      throw new KGraphHttpError(502, "k-graph-saas login response did not include access_token");
    }
    return this.configStore.update({
      ...overrideBaseUrl ? { baseUrl: overrideBaseUrl } : {},
      token,
      username: String(username || "").trim()
    });
  }
  async checkHealth(signal) {
    try {
      const res = await this.request("/api/system/ready", { anonymous: true, signal });
      return { reachable: true, status: res.status, ready: res.data?.status === "ready", detail: res.data };
    } catch (error) {
      try {
        const res = await this.request("/api/system/health", { anonymous: true, signal });
        return { reachable: true, status: res.status, ready: false, detail: res.data };
      } catch (inner) {
        return { reachable: false, status: inner?.status || 502, ready: false, error: error?.message || String(error) };
      }
    }
  }
  async listKnowledgeBases(signal) {
    const res = await this.request("/api/v1/knowledge/tools/list_kbs", { method: "GET", signal });
    return res.data;
  }
  async listGraphs(signal) {
    const res = await this.request("/api/graph/list", { signal });
    return res.data;
  }
  async queryKb({ kb_id, query, query_text, file_name }, signal) {
    const text = String(query_text ?? query ?? "").trim();
    const res = await this.request("/api/v1/knowledge/tools/query_kb", {
      method: "POST",
      body: { kb_id, query_text: text, ...file_name ? { file_name } : {} },
      signal
    });
    return res.data;
  }
  async getGraphInsights(kb_id, signal) {
    const res = await this.request("/api/graph/insights", { query: { kb_id }, signal });
    return res.data;
  }
  async dualRetrieve(kb_id, { query, mode = "hybrid", max_entities = 12, max_communities = 5, max_hops = 2, evidence_top_k, as_of }, signal) {
    const res = await this.request("/api/graph/dual-retrieve", {
      method: "POST",
      query: { kb_id },
      body: { query, mode, max_entities, max_communities, max_hops, evidence_top_k, as_of },
      signal
    });
    return res.data;
  }
  async getResearchEvolution(kb_id, baseline_frame_id = void 0, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/evolution`, {
      query: baseline_frame_id ? { baseline_frame_id } : void 0,
      signal
    });
    return res.data;
  }
  async getSubgraph({ kb_id, node_label = "*", max_depth = 2, max_nodes = 120, exclude_chunk = true, file_id }, signal) {
    const res = await this.request("/api/graph/subgraph", {
      query: { kb_id, node_label, max_depth, max_nodes, exclude_chunk, file_id },
      signal
    });
    return res.data;
  }
  async getGraphEvidence({ kb_id, kind, record_id, limit = 5 }, signal) {
    const res = await this.request("/api/graph/evidence", {
      query: { kb_id, kind, record_id, limit },
      signal
    });
    return res.data;
  }
  async explainGraphPath(kb_id, pathPayload, signal) {
    const res = await this.request("/api/graph/explain", {
      method: "POST",
      query: { kb_id },
      body: pathPayload,
      signal
    });
    return res.data;
  }
  async downloadPathReport(kb_id, pathPayload, signal) {
    const res = await this.request("/api/graph/path-report", {
      method: "POST",
      query: { kb_id },
      body: pathPayload,
      accept: "text/markdown",
      signal
    });
    return res.rawText;
  }
  async getResearchAlerts(signal) {
    const res = await this.request("/api/knowledge/research/alerts", { signal });
    return res.data;
  }
  async getResearchWorkspace(kb_id, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}`, { signal });
    return res.data;
  }
  async createResearchTopic({ name, query, embedding_model_spec, count = 6, time_range, sites = [] }, signal) {
    const res = await this.request("/api/knowledge/research/topics", {
      method: "POST",
      body: {
        name,
        query,
        embedding_model_spec,
        count,
        ...time_range ? { time_range } : {},
        ...sites.length > 0 ? { sites } : {}
      },
      signal
    });
    return res.data;
  }
  async submitResearchSearch(kb_id, { query, count = 6, time_range, sites = [] }, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/search`, {
      method: "POST",
      body: {
        query,
        count,
        ...time_range ? { time_range } : {},
        ...sites.length > 0 ? { sites } : {}
      },
      signal
    });
    return res.data;
  }
  async subscribeResearchSource(kb_id, { url, interval_hours = 0 }, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/sources`, {
      method: "POST",
      body: { url, interval_hours },
      signal
    });
    return res.data;
  }
  async captureGraphFrame(kb_id, title, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/frames`, {
      method: "POST",
      body: { title },
      signal
    });
    return res.data;
  }
  async getResearchHistory(kb_id, { source_id, before } = {}, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/history`, {
      query: { source_id, before },
      signal
    });
    return res.data;
  }
  async getResearchRevision(kb_id, revision_id, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/history/${encodeURIComponent(revision_id)}`, {
      signal
    });
    return res.data;
  }
  async getResearchReport(kb_id, run_id, fmt = void 0, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/reports/${encodeURIComponent(run_id)}`, {
      query: fmt ? { fmt } : void 0,
      signal
    });
    return fmt ? res.rawText : res.data;
  }
  async getResearchFrames(kb_id, frame_id = void 0, signal) {
    const suffix = frame_id ? `/frames/${encodeURIComponent(frame_id)}` : "/frames";
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}${suffix}`, { signal });
    return res.data;
  }
};

// src/shared/graph-math.js
var MAX_PATH_HOPS = 8;
function normalizeGraphPayload(payload) {
  const root = payload?.data && (Array.isArray(payload.data.nodes) || Array.isArray(payload.data.edges)) ? payload.data : payload?.graph && (Array.isArray(payload.graph.nodes) || Array.isArray(payload.graph.edges)) ? payload.graph : payload || {};
  const rawNodes = Array.isArray(root.nodes) ? root.nodes : [];
  const rawEdges = Array.isArray(root.edges) ? root.edges : Array.isArray(root.relationships) ? root.relationships : [];
  const nodeMap = /* @__PURE__ */ new Map();
  for (const item of rawNodes) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id ?? item.node_id ?? item.name ?? "").trim();
    if (!id) continue;
    const name = String(item.name ?? item.label ?? item.title ?? id);
    const labels = Array.isArray(item.labels) ? item.labels.map(String) : item.entity_type ? [String(item.entity_type)] : item.type ? [String(item.type)] : [];
    const props = item.properties && typeof item.properties === "object" ? item.properties : {};
    const primaryLabel = String(item.type || props.label || labels[0] || item.group || "Entity");
    const entityId = String(props.entity_id ?? item.entity_id ?? "").trim();
    const chunkId = String(props.chunk_id ?? props.source_chunk_id ?? item.chunk_id ?? "").trim();
    const fileIds = Array.isArray(item.file_ids) ? item.file_ids.map(String) : props.file_id ? [String(props.file_id)] : [];
    nodeMap.set(id, {
      id,
      name,
      labels,
      type: primaryLabel,
      entityId: entityId || id,
      chunkId,
      recordKind: primaryLabel === "Chunk" ? "chunk" : "entity",
      recordId: primaryLabel === "Chunk" ? chunkId || id : entityId || id,
      description: String(item.description ?? props.description ?? props.content_preview ?? item.summary ?? ""),
      file_ids: fileIds,
      properties: props,
      raw: item
    });
  }
  const edges = [];
  const seenEdge = /* @__PURE__ */ new Set();
  for (let i = 0; i < rawEdges.length; i += 1) {
    const item = rawEdges[i];
    if (!item || typeof item !== "object") continue;
    const props = item.properties && typeof item.properties === "object" ? item.properties : {};
    const source = String(item.source ?? item.source_id ?? item.from ?? item.start ?? "").trim();
    const target = String(item.target ?? item.target_id ?? item.to ?? item.end ?? "").trim();
    if (!source || !target) continue;
    if (!nodeMap.has(source)) {
      nodeMap.set(source, { id: source, name: source, labels: ["Entity"], type: "Entity", entityId: source, chunkId: "", recordKind: "entity", recordId: source, description: "", file_ids: [], properties: {}, raw: { id: source } });
    }
    if (!nodeMap.has(target)) {
      nodeMap.set(target, { id: target, name: target, labels: ["Entity"], type: "Entity", entityId: target, chunkId: "", recordKind: "entity", recordId: target, description: "", file_ids: [], properties: {}, raw: { id: target } });
    }
    const label = String(props.type ?? item.type ?? item.label ?? item.relation ?? item.r ?? "RELATED_TO");
    const tripleId = String(props.triple_id ?? item.triple_id ?? "").trim();
    const chunkId = String(props.chunk_id ?? item.chunk_id ?? "").trim();
    const id = String(item.id ?? item.edge_id ?? tripleId ?? `${source}::${label}::${target}::${i}`);
    if (seenEdge.has(id)) continue;
    seenEdge.add(id);
    const fileIds = Array.isArray(item.file_ids) ? item.file_ids.map(String) : props.file_id ? [String(props.file_id)] : [];
    edges.push({
      id,
      source,
      target,
      label,
      tripleId,
      chunkId,
      recordKind: "triple",
      recordId: tripleId || id,
      description: String(item.description ?? props.description ?? item.summary ?? ""),
      file_ids: fileIds,
      properties: props,
      raw: item
    });
  }
  return {
    nodes: Array.from(nodeMap.values()),
    edges
  };
}
function findShortestPath(graph, startId, targetId, options = {}) {
  const maxHops = Math.max(1, Math.min(MAX_PATH_HOPS, Number(options.maxHops) || MAX_PATH_HOPS));
  const allowReverse = options.allowReverse !== false;
  const fileId = options.fileId ? String(options.fileId) : null;
  const start = String(startId || "").trim();
  const target = String(targetId || "").trim();
  if (!start || !target || start === target) {
    return null;
  }
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  if (!nodeById.has(start) || !nodeById.has(target)) {
    return null;
  }
  const adjacency = /* @__PURE__ */ new Map();
  for (const edge of graph.edges) {
    if (fileId && edge.file_ids.length > 0 && !edge.file_ids.includes(fileId)) {
      continue;
    }
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, []);
    adjacency.get(edge.source).push({ next: edge.target, edge, reversed: false });
    if (allowReverse) {
      if (!adjacency.has(edge.target)) adjacency.set(edge.target, []);
      adjacency.get(edge.target).push({ next: edge.source, edge, reversed: true });
    }
  }
  const queue = [{ nodeId: start, steps: [] }];
  const visited = /* @__PURE__ */ new Set([start]);
  while (queue.length > 0) {
    const current = queue.shift();
    if (current.steps.length >= maxHops) continue;
    const neighbors = adjacency.get(current.nodeId) || [];
    for (const hop of neighbors) {
      if (visited.has(hop.next)) continue;
      const nextSteps = [
        ...current.steps,
        {
          from: current.nodeId,
          to: hop.next,
          edge: hop.edge,
          reversed: hop.reversed
        }
      ];
      if (hop.next === target) {
        const nodeIds = [start, ...nextSteps.map((s) => s.to)];
        return {
          start: nodeById.get(start),
          target: nodeById.get(target),
          hops: nextSteps.length,
          nodeIds,
          edgeIds: nextSteps.map((s) => s.edge.id),
          steps: nextSteps.map((s, idx) => ({
            index: idx + 1,
            fromId: s.from,
            fromName: nodeById.get(s.from)?.name ?? s.from,
            toId: s.to,
            toName: nodeById.get(s.to)?.name ?? s.to,
            edgeId: s.edge.id,
            tripleId: s.edge.tripleId || "",
            chunkId: s.edge.chunkId || "",
            relation: s.edge.label,
            sourceId: s.edge.source,
            targetId: s.edge.target,
            reversed: s.reversed
          }))
        };
      }
      visited.add(hop.next);
      queue.push({ nodeId: hop.next, steps: nextSteps });
    }
  }
  return null;
}
function toGraphPathRequest(pathResult, fileId = null) {
  if (!pathResult || !Array.isArray(pathResult.steps) || pathResult.steps.length === 0) {
    return null;
  }
  const steps = [];
  for (const s of pathResult.steps) {
    if (!s.tripleId || !s.chunkId) {
      return null;
    }
    steps.push({
      triple_id: s.tripleId,
      chunk_id: s.chunkId,
      reverse: Boolean(s.reversed)
    });
  }
  return {
    steps,
    file_id: fileId || null
  };
}

// src/host/tools.js
function textResult(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return [{ type: "text", text }];
}
function makeTool({ name, description, parameters, execute }) {
  return {
    name,
    description,
    parameters: {
      type: "object",
      additionalProperties: false,
      ...parameters
    },
    output: {
      schema: { type: "string" },
      render: (_args, value) => textResult(value)
    },
    async execute(args, exec) {
      const result = await execute(args || {}, exec?.signal);
      return typeof result === "string" ? result : JSON.stringify(result, null, 2);
    }
  };
}
function createKGraphTools(client) {
  return [
    makeTool({
      name: "kgraph_list_kbs",
      description: "List visible k-graph-saas knowledge bases and Milvus graph-enabled databases, plus unread research change alerts.",
      parameters: {
        properties: {
          include_alerts: {
            type: "boolean",
            description: "Include unread web-research change alert counts per knowledge base (default true)."
          }
        }
      },
      async execute(args, signal) {
        const [graphs, alerts] = await Promise.all([
          client.listGraphs(signal).catch(() => null),
          args.include_alerts === false ? Promise.resolve(null) : client.getResearchAlerts(signal).catch(() => null)
        ]);
        let kbs = graphs?.data;
        if (!Array.isArray(kbs)) {
          const fallback = await client.listKnowledgeBases(signal);
          kbs = fallback?.knowledge_bases || fallback;
        }
        return { knowledge_bases: kbs, research_alerts: alerts };
      }
    }),
    makeTool({
      name: "kgraph_query_kb",
      description: "Search a k-graph-saas knowledge base (vector + hybrid retrieval) for relevant passages and document references.",
      parameters: {
        required: ["kb_id", "query"],
        properties: {
          kb_id: { type: "string", description: "Knowledge base ID returned by kgraph_list_kbs." },
          query: { type: "string", description: "Search query or question." },
          file_name: { type: "string", description: "Optional file name filter." }
        }
      },
      async execute(args, signal) {
        return client.queryKb(
          {
            kb_id: args.kb_id,
            query_text: args.query,
            file_name: args.file_name
          },
          signal
        );
      }
    }),
    makeTool({
      name: "kgraph_subgraph",
      description: "Query a Neo4j entity-relation subgraph from a Milvus knowledge base in k-graph-saas.",
      parameters: {
        required: ["kb_id"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." },
          node_label: { type: "string", description: 'Entity keyword or "*" for overview (default "*").' },
          max_depth: { type: "integer", description: "Hop depth 1-3 (default 2)." },
          max_nodes: { type: "integer", description: "Maximum nodes to return 1-300 (default 80)." },
          exclude_chunk: { type: "boolean", description: "Exclude raw Chunk nodes (default true)." },
          file_id: { type: "string", description: "Optional file ID to restrict the subgraph." }
        }
      },
      async execute(args, signal) {
        const raw = await client.getSubgraph(
          {
            kb_id: args.kb_id,
            node_label: args.node_label || "*",
            max_depth: Math.max(1, Math.min(3, Number(args.max_depth) || 2)),
            max_nodes: Math.max(1, Math.min(300, Number(args.max_nodes) || 80)),
            exclude_chunk: args.exclude_chunk !== false,
            file_id: args.file_id
          },
          signal
        );
        const normalized = normalizeGraphPayload(raw);
        return {
          kb_id: args.kb_id,
          node_count: normalized.nodes.length,
          edge_count: normalized.edges.length,
          nodes: normalized.nodes.map((n) => ({
            id: n.id,
            entity_id: n.entityId,
            name: n.name,
            type: n.type
          })),
          edges: normalized.edges.map((e) => ({
            id: e.id,
            triple_id: e.tripleId,
            chunk_id: e.chunkId,
            source: e.source,
            target: e.target,
            relation: e.label
          }))
        };
      }
    }),
    makeTool({
      name: "kgraph_shortest_path",
      description: "Find the shortest relationship path (1-8 hops) between two entities in a k-graph-saas knowledge graph, optionally returning Markdown source evidence.",
      parameters: {
        required: ["kb_id", "start_entity", "target_entity"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." },
          start_entity: { type: "string", description: "Start entity ID or exact/partial entity name." },
          target_entity: { type: "string", description: "Target entity ID or exact/partial entity name." },
          allow_reverse: { type: "boolean", description: "Allow traversing edges in reverse without flipping original arrows (default true)." },
          max_hops: { type: "integer", description: "Maximum hops 1-8 (default 8)." },
          file_id: { type: "string", description: "Optional file ID filter." },
          include_evidence_markdown: { type: "boolean", description: "Also fetch verifiable Markdown evidence report from /api/graph/path-report (default true)." }
        }
      },
      async execute(args, signal) {
        const raw = await client.getSubgraph(
          {
            kb_id: args.kb_id,
            node_label: "*",
            max_depth: 3,
            max_nodes: 300,
            exclude_chunk: true,
            file_id: args.file_id
          },
          signal
        );
        const graph = normalizeGraphPayload(raw);
        const resolveNode = (query) => {
          const q = String(query || "").trim().toLowerCase();
          return graph.nodes.find((n) => n.id.toLowerCase() === q || n.entityId.toLowerCase() === q) || graph.nodes.find((n) => n.name.toLowerCase() === q) || graph.nodes.find((n) => n.name.toLowerCase().includes(q));
        };
        const startNode = resolveNode(args.start_entity);
        const targetNode = resolveNode(args.target_entity);
        if (!startNode || !targetNode) {
          return {
            found: false,
            error: `Could not locate ${!startNode ? `start entity "${args.start_entity}"` : `target entity "${args.target_entity}"`} in loaded subgraph (${graph.nodes.length} nodes).`
          };
        }
        const path = findShortestPath(graph, startNode.id, targetNode.id, {
          allowReverse: args.allow_reverse !== false,
          maxHops: args.max_hops || 8,
          fileId: args.file_id
        });
        if (!path) {
          return {
            found: false,
            start: { id: startNode.id, name: startNode.name },
            target: { id: targetNode.id, name: targetNode.name },
            message: "No path found within hop limit in loaded subgraph."
          };
        }
        let evidenceMarkdown = null;
        if (args.include_evidence_markdown !== false) {
          const payload = toGraphPathRequest(path, args.file_id || null);
          if (payload) {
            evidenceMarkdown = await client.downloadPathReport(args.kb_id, payload, signal).catch(() => null);
          }
        }
        return {
          found: true,
          hops: path.hops,
          steps: path.steps,
          evidence_markdown: evidenceMarkdown
        };
      }
    }),
    makeTool({
      name: "kgraph_evidence",
      description: "Inspect original document chunks and line locations supporting a specific graph entity, triple, or chunk.",
      parameters: {
        required: ["kb_id", "kind", "record_id"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." },
          kind: { type: "string", enum: ["entity", "triple", "chunk"], description: "Graph record kind." },
          record_id: { type: "string", description: "entity_id, triple_id, or chunk_id." },
          limit: { type: "integer", description: "Max evidence items 1-20 (default 5)." }
        }
      },
      async execute(args, signal) {
        return client.getGraphEvidence(
          {
            kb_id: args.kb_id,
            kind: args.kind,
            record_id: args.record_id,
            limit: Math.max(1, Math.min(20, Number(args.limit) || 5))
          },
          signal
        );
      }
    }),
    makeTool({
      name: "kgraph_research_workspace",
      description: "Read a k-graph-saas topic research workspace: monitored web sources, change alerts, shared team memory notes, report runs, and 3D graph snapshots.",
      parameters: {
        required: ["kb_id"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." }
        }
      },
      async execute(args, signal) {
        return client.getResearchWorkspace(args.kb_id, signal);
      }
    }),
    makeTool({
      name: "kgraph_research_create",
      description: "Create a new k-graph-saas web research topic knowledge base from a research query (or submit a supplemental search to an existing kb_id).",
      parameters: {
        required: ["query"],
        properties: {
          kb_id: { type: "string", description: "Optional existing kb_id to supplement; omit to create a brand-new topic KB." },
          name: { type: "string", description: "Topic KB name (required when creating a new topic)." },
          query: { type: "string", description: "Web research query." },
          embedding_model_spec: { type: "string", description: "Embedding model spec for new Milvus KB (required when creating a new topic)." },
          count: { type: "integer", description: "Number of public web sources to collect (1-12, default 6)." },
          time_range: { type: "string", enum: ["OneDay", "OneWeek", "OneMonth", "OneYear"], description: "Optional search freshness window." }
        }
      },
      async execute(args, signal) {
        if (args.kb_id) {
          return client.submitResearchSearch(
            args.kb_id,
            { query: args.query, count: Number(args.count) || 6, time_range: args.time_range },
            signal
          );
        }
        if (!args.name || !args.embedding_model_spec) {
          throw new Error('Creating a new research topic requires both "name" and "embedding_model_spec" (or pass an existing "kb_id").');
        }
        return client.createResearchTopic(
          {
            name: args.name,
            query: args.query,
            embedding_model_spec: args.embedding_model_spec,
            count: Number(args.count) || 6,
            time_range: args.time_range
          },
          signal
        );
      }
    }),
    makeTool({
      name: "kgraph_research_diff",
      description: "Read research revision timeline or inspect a specific immutable webpage snapshot and line-by-line version diff.",
      parameters: {
        required: ["kb_id"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." },
          source_id: { type: "string", description: "Optional source ID when listing history." },
          revision_id: { type: "integer", description: "If provided, fetch full snapshot & diff for this revision ID." }
        }
      },
      async execute(args, signal) {
        if (args.revision_id) {
          return client.getResearchRevision(args.kb_id, args.revision_id, signal);
        }
        return client.getResearchHistory(args.kb_id, { source_id: args.source_id }, signal);
      }
    }),
    makeTool({
      name: "kgraph_research_report",
      description: "Read or export a version-cited research team report (JSON, Markdown, or printable HTML).",
      parameters: {
        required: ["kb_id", "run_id"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." },
          run_id: { type: "string", description: "32-char hex research team run ID." },
          fmt: { type: "string", enum: ["md", "html"], description: 'Optional export format ("md" or "html"); omit for structured JSON.' }
        }
      },
      async execute(args, signal) {
        return client.getResearchReport(args.kb_id, args.run_id, args.fmt, signal);
      }
    }),
    makeTool({
      name: "kgraph_frames",
      description: "Read the live 3D entity-relation graph projection, fetch a historical frame by ID, or capture a new named snapshot.",
      parameters: {
        required: ["kb_id"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." },
          frame_id: { type: "integer", description: "Optional historical frame ID to inspect." },
          capture_title: { type: "string", description: "If provided, capture and save a new snapshot with this title." }
        }
      },
      async execute(args, signal) {
        if (args.capture_title) {
          return client.captureGraphFrame(args.kb_id, args.capture_title, signal);
        }
        return client.getResearchFrames(args.kb_id, args.frame_id, signal);
      }
    }),
    makeTool({
      name: "kgraph_insights",
      description: "Run GraphRAG community detection, PageRank hub ranking, cross-community bridge discovery, and Cognee-style graph health diagnostics.",
      parameters: {
        required: ["kb_id"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." }
        }
      },
      async execute(args, signal) {
        return client.getGraphInsights(args.kb_id, signal);
      }
    }),
    makeTool({
      name: "kgraph_dual_retrieve",
      description: "Search local graph facts and global communities. Check limited and snapshot before citing. Live triples include sources. Document candidates are not proof of a relationship.",
      parameters: {
        required: ["kb_id", "query"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." },
          query: { type: "string", description: "Question or entity/theme query." },
          mode: { type: "string", enum: ["hybrid", "local", "global"], description: 'Retrieval mode (default "hybrid").' },
          max_entities: { type: "integer", description: "Max fused entities 1-50 (default 12)." },
          max_communities: { type: "integer", description: "Max global communities 1-20 (default 5)." },
          max_hops: { type: "integer", description: "Local neighborhood hop depth 1-3 (default 2)." },
          evidence_top_k: {
            type: "integer",
            minimum: 0,
            maximum: 20,
            description: "Also retrieve current document candidates. Default 0. May call configured embedding/reranking models; use only when requested. Incompatible with as_of."
          },
          as_of: { type: "string", format: "date-time", description: "Search the last saved snapshot at or before this ISO timestamp with timezone, never live data." }
        }
      },
      async execute(args, signal) {
        if (args.as_of !== void 0 && (typeof args.as_of !== "string" || !args.as_of.trim())) {
          throw new Error("as_of must be a non-empty timestamp with timezone");
        }
        if (args.evidence_top_k !== void 0 && (!Number.isInteger(args.evidence_top_k) || args.evidence_top_k < 0 || args.evidence_top_k > 20)) {
          throw new Error("evidence_top_k must be an integer in [0, 20]");
        }
        if (args.as_of && args.evidence_top_k) throw new Error("as_of cannot include live evidence");
        return client.dualRetrieve(
          args.kb_id,
          {
            query: args.query,
            mode: args.mode || "hybrid",
            max_entities: Math.max(1, Math.min(50, Number(args.max_entities) || 12)),
            max_communities: Math.max(1, Math.min(20, Number(args.max_communities) || 5)),
            max_hops: Math.max(1, Math.min(3, Number(args.max_hops) || 2)),
            evidence_top_k: args.evidence_top_k,
            as_of: args.as_of
          },
          signal
        );
      }
    }),
    makeTool({
      name: "kgraph_evolution",
      description: "Run Graphiti-style temporal knowledge graph evolution across saved snapshots: detect emerged/retired entities, invalidated relations, and fact conflicts/mutations.",
      parameters: {
        required: ["kb_id"],
        properties: {
          kb_id: { type: "string", description: "Milvus knowledge base ID." },
          baseline_frame_id: { type: "integer", description: "Optional historical frame ID to compare against (defaults to most recent saved frame)." }
        }
      },
      async execute(args, signal) {
        return client.getResearchEvolution(args.kb_id, args.baseline_frame_id, signal);
      }
    })
  ];
}

// src/mcp/stdio-server.js
var MCP_SERVER_NAME = "k-graph-saas-mcp";
var MCP_SERVER_VERSION = "0.2.0";
var SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];
var MUTATING_TOOLS = /* @__PURE__ */ new Set(["kgraph_research_create", "kgraph_frames"]);
function jsonRpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}
function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function sanitizeErrorMessage(raw, credential) {
  let text = String(raw || "Tool execution failed");
  if (credential && credential.length >= 6) {
    text = text.split(credential).join("[REDACTED]");
  }
  return text.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]").replace(/\byxkey_[A-Za-z0-9._-]+/g, "[REDACTED]");
}
function createMcpHandler({ configStore, client } = {}) {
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
      openWorldHint: tool.name === "kgraph_research_create"
    }
  }));
  return async function handleMessage(message, signal) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      return jsonRpcError(null, -32600, "Invalid Request: expected JSON-RPC object");
    }
    const { jsonrpc, id, method, params } = message;
    if (jsonrpc !== "2.0" || typeof method !== "string" || !method) {
      return jsonRpcError(id ?? null, -32600, "Invalid Request: jsonrpc 2.0 and string method are required");
    }
    const isNotification = id === void 0;
    if (method === "notifications/initialized" || method.startsWith("notifications/")) {
      return null;
    }
    if (method === "initialize") {
      const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
      return isNotification ? null : jsonRpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
        instructions: "k-graph-saas knowledge graph & research MCP server. Start with kgraph_list_kbs to discover accessible kb_id values, then query subgraphs, 1-8 hop evidence paths, GraphRAG insights, LightRAG dual retrieval, or Graphiti temporal evolution."
      });
    }
    if (method === "ping") {
      return isNotification ? null : jsonRpcResult(id, {});
    }
    if (method === "tools/list") {
      return isNotification ? null : jsonRpcResult(id, { tools: toolDescriptors });
    }
    if (method === "tools/call") {
      const toolName = params?.name;
      const args = params?.arguments ?? {};
      if (typeof toolName !== "string" || !toolMap.has(toolName)) {
        return isNotification ? null : jsonRpcError(id, -32602, `Unknown tool: ${String(toolName || "")}`);
      }
      if (args === null || typeof args !== "object" || Array.isArray(args)) {
        return isNotification ? null : jsonRpcError(id, -32602, "Tool arguments must be a JSON object");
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
        if (value === void 0 || value === null) {
          return isNotification ? null : jsonRpcError(id, -32602, `Missing required argument "${field}" for ${toolName}`);
        }
        if (expectedType === "string" && (typeof value !== "string" || !value.trim())) {
          return isNotification ? null : jsonRpcError(id, -32602, `Argument "${field}" for ${toolName} must be a non-empty string`);
        }
      }
      try {
        const rawResult = await tool.execute(args, { signal });
        const text = typeof rawResult === "string" ? rawResult : JSON.stringify(rawResult ?? "");
        return isNotification ? null : jsonRpcResult(id, {
          content: [{ type: "text", text }],
          isError: false
        });
      } catch (error) {
        const credential = store.getResolved?.().credential || "";
        const safeMessage = sanitizeErrorMessage(error?.message || error, credential);
        return isNotification ? null : jsonRpcResult(id, {
          content: [{ type: "text", text: safeMessage }],
          isError: true
        });
      }
    }
    return isNotification ? null : jsonRpcError(id, -32601, `Method not found: ${method}`);
  };
}
function startStdioMcpServer({
  input = process.stdin,
  output = process.stdout,
  configStore,
  client,
  handler
} = {}) {
  const store = configStore || client?.configStore || new KGraphConfigStore({}, { envOverridesPersisted: true });
  const handleMessage = handler || createMcpHandler({ configStore: store, client });
  const abortController = new AbortController();
  const rl = createInterface({ input, crlfDelay: Infinity });
  let queue = Promise.resolve();
  const writeResponse = (payload) => {
    if (payload && !output.destroyed) {
      output.write(`${JSON.stringify(payload)}
`);
    }
  };
  rl.on("line", (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    queue = queue.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        writeResponse(jsonRpcError(null, -32700, "Parse error: invalid JSON"));
        return;
      }
      try {
        const response = await handleMessage(parsed, abortController.signal);
        writeResponse(response);
      } catch (error) {
        if (parsed && typeof parsed === "object" && parsed.id !== void 0) {
          const credential = store.getResolved?.().credential || "";
          const safeMessage = sanitizeErrorMessage(error?.message || error, credential);
          writeResponse(jsonRpcError(parsed.id, -32603, safeMessage));
        }
      }
    });
  });
  const closed = new Promise((resolve) => {
    rl.once("close", () => {
      queue.then(resolve, resolve);
    });
  });
  return {
    closed,
    close() {
      abortController.abort();
      rl.close();
    }
  };
}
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
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
export {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  createMcpHandler,
  startStdioMcpServer
};
