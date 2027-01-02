// Built from packages/dsh-plugin/src/host/index.js — do not edit directly.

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
  async createResearchTopic({ name: name2, query, embedding_model_spec, count = 6, time_range, sites = [] }, signal) {
    const res = await this.request("/api/knowledge/research/topics", {
      method: "POST",
      body: {
        name: name2,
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
    const name2 = String(item.name ?? item.label ?? item.title ?? id);
    const labels = Array.isArray(item.labels) ? item.labels.map(String) : item.entity_type ? [String(item.entity_type)] : item.type ? [String(item.type)] : [];
    const props = item.properties && typeof item.properties === "object" ? item.properties : {};
    const primaryLabel = String(item.type || props.label || labels[0] || item.group || "Entity");
    const entityId = String(props.entity_id ?? item.entity_id ?? "").trim();
    const chunkId = String(props.chunk_id ?? props.source_chunk_id ?? item.chunk_id ?? "").trim();
    const fileIds = Array.isArray(item.file_ids) ? item.file_ids.map(String) : props.file_id ? [String(props.file_id)] : [];
    nodeMap.set(id, {
      id,
      name: name2,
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
function makeTool({ name: name2, description, parameters, execute }) {
  return {
    name: name2,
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
function registerKGraphTools(ctx, client) {
  const tools = createKGraphTools(client);
  for (const tool of tools) {
    ctx.effect(() => ctx.tools.register(tool), `k-graph-saas: tool ${tool.name}`);
  }
  return tools.map((t) => t.name);
}

// src/host/web-routes.js
var KGRAPH_ROUTE_PREFIX = "/api/kgraph";
var MAX_BODY_BYTES = 256 * 1024;
var ALLOWED_UPSTREAM_PREFIXES = [
  "/graph/",
  "/knowledge/research",
  "/v1/knowledge/tools/",
  "/system/ready",
  "/system/health"
];
var READONLY_POST_PATHS = /* @__PURE__ */ new Set([
  "/graph/dual-retrieve",
  "/graph/explain",
  "/graph/path-report",
  "/v1/knowledge/tools/query_kb"
]);
function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(payload));
}
async function readBoundedBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.byteLength;
    if (size > MAX_BODY_BYTES) {
      req.resume();
      return null;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}
function isOwnerPeer(peer) {
  return peer?.principal?.kind === "owner";
}
function resolveAllowedUpstreamPath(subPath) {
  if (!subPath || !subPath.startsWith("/")) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(subPath);
  } catch {
    return null;
  }
  if (decoded.includes("%") || decoded.includes("..") || decoded.includes("\\") || decoded.includes("\0") || decoded.includes("//")) {
    return null;
  }
  const permitted = ALLOWED_UPSTREAM_PREFIXES.some((prefix) => {
    if (prefix.endsWith("/")) {
      return decoded.startsWith(prefix);
    }
    return decoded === prefix || decoded.startsWith(`${prefix}/`);
  });
  if (!permitted) return null;
  return `/api${subPath}`;
}
function createKGraphWebHandler(configStore, client) {
  return async function handleKGraphRequest(req, res, peer) {
    if (!peer) {
      sendJson(res, 401, { code: "unauthorized", message: "Authentication required" });
      return;
    }
    const rawUrl = req.url || "/";
    const parsedUrl = new URL(rawUrl, "http://localhost");
    const pathname = parsedUrl.pathname;
    if (!pathname.startsWith(KGRAPH_ROUTE_PREFIX)) {
      sendJson(res, 404, { code: "not-found", message: "Route not found" });
      return;
    }
    const subPath = pathname.slice(KGRAPH_ROUTE_PREFIX.length) || "/";
    const method = (req.method || "GET").toUpperCase();
    try {
      if (subPath === "/_config") {
        if (method === "GET") {
          sendJson(res, 200, configStore.getPublicSnapshot());
          return;
        }
        if (method === "POST" || method === "PUT") {
          if (!isOwnerPeer(peer)) {
            sendJson(res, 403, { code: "forbidden", message: "Owner access required to update k-graph-saas settings" });
            return;
          }
          const raw = await readBoundedBody(req);
          if (raw === null) {
            sendJson(res, 413, { code: "payload-too-large", message: "Request body exceeds 256 KiB" });
            return;
          }
          let body2;
          try {
            body2 = raw ? JSON.parse(raw) : {};
          } catch {
            sendJson(res, 400, { code: "bad-request", message: "Invalid JSON body" });
            return;
          }
          const updated = configStore.update(body2);
          sendJson(res, 200, updated);
          return;
        }
        res.statusCode = 405;
        res.setHeader("allow", "GET, POST, PUT");
        res.end();
        return;
      }
      if (subPath === "/_login") {
        if (method !== "POST") {
          res.statusCode = 405;
          res.setHeader("allow", "POST");
          res.end();
          return;
        }
        if (!isOwnerPeer(peer)) {
          sendJson(res, 403, { code: "forbidden", message: "Owner access required to sign in" });
          return;
        }
        const raw = await readBoundedBody(req);
        if (raw === null) {
          sendJson(res, 413, { code: "payload-too-large", message: "Request body exceeds 256 KiB" });
          return;
        }
        let body2;
        try {
          body2 = raw ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { code: "bad-request", message: "Invalid JSON body" });
          return;
        }
        if (!body2.username || !body2.password) {
          sendJson(res, 400, { code: "bad-request", message: "username and password are required" });
          return;
        }
        const normalizedBase = body2.baseUrl ? normalizeBaseUrl(body2.baseUrl) : void 0;
        const snapshot = await client.loginWithPassword(body2.username, body2.password, normalizedBase);
        sendJson(res, 200, snapshot);
        return;
      }
      if (subPath === "/_health") {
        if (method !== "GET") {
          res.statusCode = 405;
          res.setHeader("allow", "GET");
          res.end();
          return;
        }
        const health = await client.checkHealth();
        sendJson(res, 200, { ...health, config: configStore.getPublicSnapshot() });
        return;
      }
      const upstreamPath = resolveAllowedUpstreamPath(subPath);
      if (!upstreamPath) {
        sendJson(res, 403, { code: "forbidden-path", message: `Upstream path is not permitted: ${subPath}` });
        return;
      }
      const isMutating = method !== "GET" && method !== "HEAD" && !(method === "POST" && READONLY_POST_PATHS.has(subPath));
      if (isMutating && !isOwnerPeer(peer)) {
        sendJson(res, 403, { code: "forbidden", message: "Owner access required for state-mutating k-graph-saas operations" });
        return;
      }
      const query = Object.fromEntries(parsedUrl.searchParams.entries());
      let body = void 0;
      if (method !== "GET" && method !== "HEAD") {
        const raw = await readBoundedBody(req);
        if (raw === null) {
          sendJson(res, 413, { code: "payload-too-large", message: "Request body exceeds 256 KiB" });
          return;
        }
        if (raw) {
          body = raw;
        }
      }
      const forwardHeaders = {};
      if (req.headers["content-type"]) {
        forwardHeaders["content-type"] = String(req.headers["content-type"]);
      }
      if (req.headers.accept) {
        forwardHeaders.accept = String(req.headers.accept);
      }
      const upstream = await client.request(upstreamPath, {
        method,
        query,
        headers: forwardHeaders,
        body
      });
      res.statusCode = upstream.status;
      res.setHeader("content-type", upstream.contentType || "application/json; charset=utf-8");
      if (upstream.contentDisposition) {
        res.setHeader("content-disposition", upstream.contentDisposition);
      }
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-content-type-options", "nosniff");
      res.end(upstream.rawText);
    } catch (error) {
      if (error instanceof KGraphHttpError) {
        sendJson(res, error.status, {
          code: "upstream-error",
          status: error.status,
          message: error.message,
          detail: error.body
        });
        return;
      }
      sendJson(res, 400, {
        code: "bad-request",
        message: error?.message || "Unexpected k-graph-saas proxy error"
      });
    }
  };
}
function registerKGraphWebRoutes(ctx, configStore, client) {
  const handler = createKGraphWebHandler(configStore, client);
  ctx.effect(
    () => ctx.webServer.register({
      kind: "prefix",
      auth: "required",
      path: KGRAPH_ROUTE_PREFIX,
      handler
    }),
    `k-graph-saas: web route ${KGRAPH_ROUTE_PREFIX}`
  );
}

// src/host/index.js
var name = "k-graph-saas";
function apply(ctx, config = {}) {
  const configStore = new KGraphConfigStore(config);
  const client = new KGraphClient(configStore);
  ctx.inject(["tools"], (scope) => {
    registerKGraphTools(scope, client);
  });
  ctx.inject(["webServer"], (scope) => {
    registerKGraphWebRoutes(scope, configStore, client);
  });
}
export {
  KGRAPH_ROUTE_PREFIX,
  KGraphClient,
  KGraphConfigStore,
  KGraphHttpError,
  apply,
  createKGraphTools,
  createKGraphWebHandler,
  name,
  registerKGraphTools,
  registerKGraphWebRoutes,
  resolveAllowedUpstreamPath
};
