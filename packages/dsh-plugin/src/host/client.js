/**
 * Host-side HTTP client for k-graph-saas FastAPI backend.
 * Supports API Key (Bearer yxkey_...), JWT access token, and password login token exchange.
 */

export class KGraphHttpError extends Error {
  constructor(status, message, body = null) {
    super(message);
    this.name = 'KGraphHttpError';
    this.status = status;
    this.body = body;
  }
}

export class KGraphClient {
  constructor(configStore, options = {}) {
    this.configStore = configStore;
    this.fetchImpl = options.fetch || globalThis.fetch;
  }

  _buildUrl(apiPath, query = undefined) {
    const { baseUrl } = this.configStore.getResolved();
    const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
    const url = new URL(`${baseUrl}${normalizedPath}`);
    if (query && typeof query === 'object') {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') {
          url.searchParams.set(k, String(v));
        }
      }
    }
    return url.toString();
  }

  async request(apiPath, options = {}) {
    const { credential, timeoutMs } = this.configStore.getResolved();
    const url = this._buildUrl(apiPath, options.query);
    const method = (options.method || 'GET').toUpperCase();
    const headers = {
      accept: options.accept || 'application/json, text/plain, text/markdown, text/html',
      ...(options.headers || {}),
    };
    if (credential && !options.anonymous) {
      headers.authorization = `Bearer ${credential}`;
    }

    let body;
    if (options.body !== undefined && options.body !== null) {
      if (typeof options.body === 'string' || options.body instanceof URLSearchParams) {
        body = options.body;
      } else {
        headers['content-type'] = headers['content-type'] || 'application/json';
        body = JSON.stringify(options.body);
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('k-graph-saas request timed out')), timeoutMs);
    const onExternalAbort = () => controller.abort(options.signal?.reason);
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        throw new Error('Request aborted');
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    let response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body,
        signal: controller.signal,
      });
    } catch (error) {
      throw new KGraphHttpError(502, `Unable to reach k-graph-saas backend (${url}): ${error?.message || error}`);
    } finally {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }

    const contentType = response.headers.get('content-type') || '';
    const text = await response.text();
    let parsed = text;
    if (contentType.includes('application/json')) {
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const detail = typeof parsed === 'object' && parsed !== null
        ? (parsed.detail || parsed.message || JSON.stringify(parsed))
        : (text || response.statusText);
      throw new KGraphHttpError(response.status, `k-graph-saas ${response.status}: ${detail}`, parsed);
    }

    return {
      status: response.status,
      contentType,
      contentDisposition: response.headers.get('content-disposition') || '',
      data: parsed,
      rawText: text,
    };
  }

  /**
   * Exchange username & password for a JWT access token via /api/auth/token
   * and store it securely in the Host config store.
   * Only persists `overrideBaseUrl` once login succeeds.
   */
  async loginWithPassword(username, password, overrideBaseUrl = undefined) {
    const prevSnapshot = this.configStore.getResolved();
    const targetBase = overrideBaseUrl ? overrideBaseUrl.replace(/\/+$/, '') : prevSnapshot.baseUrl;
    const form = new URLSearchParams();
    form.set('username', String(username || '').trim());
    form.set('password', String(password || ''));
    const url = `${targetBase}/api/auth/token`;
    let response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: form,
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
      throw new KGraphHttpError(502, 'k-graph-saas login response did not include access_token');
    }
    return this.configStore.update({
      ...(overrideBaseUrl ? { baseUrl: overrideBaseUrl } : {}),
      token,
      username: String(username || '').trim(),
    });
  }

  async checkHealth(signal) {
    try {
      const res = await this.request('/api/system/ready', { anonymous: true, signal });
      return { reachable: true, status: res.status, ready: res.data?.status === 'ready', detail: res.data };
    } catch (error) {
      try {
        const res = await this.request('/api/system/health', { anonymous: true, signal });
        return { reachable: true, status: res.status, ready: false, detail: res.data };
      } catch (inner) {
        return { reachable: false, status: inner?.status || 502, ready: false, error: error?.message || String(error) };
      }
    }
  }

  async listKnowledgeBases(signal) {
    const res = await this.request('/api/v1/knowledge/tools/list_kbs', { method: 'GET', signal });
    return res.data;
  }

  async listGraphs(signal) {
    const res = await this.request('/api/graph/list', { signal });
    return res.data;
  }

  async queryKb({ kb_id, query, query_text, file_name }, signal) {
    const text = String(query_text ?? query ?? '').trim();
    const res = await this.request('/api/v1/knowledge/tools/query_kb', {
      method: 'POST',
      body: { kb_id, query_text: text, ...(file_name ? { file_name } : {}) },
      signal,
    });
    return res.data;
  }

  async getGraphInsights(kb_id, signal) {
    const res = await this.request('/api/graph/insights', { query: { kb_id }, signal });
    return res.data;
  }

  async dualRetrieve(kb_id, { query, mode = 'hybrid', max_entities = 12, max_communities = 5, max_hops = 2, evidence_top_k, as_of }, signal) {
    const res = await this.request('/api/graph/dual-retrieve', {
      method: 'POST',
      query: { kb_id },
      body: { query, mode, max_entities, max_communities, max_hops, evidence_top_k, as_of },
      signal,
    });
    return res.data;
  }

  async getResearchEvolution(kb_id, baseline_frame_id = undefined, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/evolution`, {
      query: baseline_frame_id ? { baseline_frame_id } : undefined,
      signal,
    });
    return res.data;
  }

  async getSubgraph({ kb_id, node_label = '*', max_depth = 2, max_nodes = 120, exclude_chunk = true, file_id }, signal) {
    const res = await this.request('/api/graph/subgraph', {
      query: { kb_id, node_label, max_depth, max_nodes, exclude_chunk, file_id },
      signal,
    });
    return res.data;
  }

  async getGraphEvidence({ kb_id, kind, record_id, limit = 5 }, signal) {
    const res = await this.request('/api/graph/evidence', {
      query: { kb_id, kind, record_id, limit },
      signal,
    });
    return res.data;
  }

  async explainGraphPath(kb_id, pathPayload, signal) {
    const res = await this.request('/api/graph/explain', {
      method: 'POST',
      query: { kb_id },
      body: pathPayload,
      signal,
    });
    return res.data;
  }

  async downloadPathReport(kb_id, pathPayload, signal) {
    const res = await this.request('/api/graph/path-report', {
      method: 'POST',
      query: { kb_id },
      body: pathPayload,
      accept: 'text/markdown',
      signal,
    });
    return res.rawText;
  }

  async getResearchAlerts(signal) {
    const res = await this.request('/api/knowledge/research/alerts', { signal });
    return res.data;
  }

  async getResearchWorkspace(kb_id, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}`, { signal });
    return res.data;
  }

  async createResearchTopic({ name, query, embedding_model_spec, count = 6, time_range, sites = [] }, signal) {
    const res = await this.request('/api/knowledge/research/topics', {
      method: 'POST',
      body: {
        name,
        query,
        embedding_model_spec,
        count,
        ...(time_range ? { time_range } : {}),
        ...(sites.length > 0 ? { sites } : {}),
      },
      signal,
    });
    return res.data;
  }

  async submitResearchSearch(kb_id, { query, count = 6, time_range, sites = [] }, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/search`, {
      method: 'POST',
      body: {
        query,
        count,
        ...(time_range ? { time_range } : {}),
        ...(sites.length > 0 ? { sites } : {}),
      },
      signal,
    });
    return res.data;
  }

  async subscribeResearchSource(kb_id, { url, interval_hours = 0 }, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/sources`, {
      method: 'POST',
      body: { url, interval_hours },
      signal,
    });
    return res.data;
  }

  async captureGraphFrame(kb_id, title, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/frames`, {
      method: 'POST',
      body: { title },
      signal,
    });
    return res.data;
  }

  async getResearchHistory(kb_id, { source_id, before } = {}, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/history`, {
      query: { source_id, before },
      signal,
    });
    return res.data;
  }

  async getResearchRevision(kb_id, revision_id, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/history/${encodeURIComponent(revision_id)}`, {
      signal,
    });
    return res.data;
  }

  async getResearchReport(kb_id, run_id, fmt = undefined, signal) {
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}/reports/${encodeURIComponent(run_id)}`, {
      query: fmt ? { fmt } : undefined,
      signal,
    });
    return fmt ? res.rawText : res.data;
  }

  async getResearchFrames(kb_id, frame_id = undefined, signal) {
    const suffix = frame_id ? `/frames/${encodeURIComponent(frame_id)}` : '/frames';
    const res = await this.request(`/api/knowledge/research/${encodeURIComponent(kb_id)}${suffix}`, { signal });
    return res.data;
  }
}
