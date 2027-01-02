import { findShortestPath, normalizeGraphPayload, toGraphPathRequest } from '../shared/graph-math.js';

function textResult(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return [{ type: 'text', text }];
}

function makeTool({ name, description, parameters, execute }) {
  return {
    name,
    description,
    parameters: {
      type: 'object',
      additionalProperties: false,
      ...parameters,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => textResult(value),
    },
    async execute(args, exec) {
      const result = await execute(args || {}, exec?.signal);
      return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
    },
  };
}

/**
 * Build the native DeepSeek Harness (dsh) tool suite backed by k-graph-saas.
 */
export function createKGraphTools(client) {
  return [
    makeTool({
      name: 'kgraph_list_kbs',
      description: 'List visible k-graph-saas knowledge bases and Milvus graph-enabled databases, plus unread research change alerts.',
      parameters: {
        properties: {
          include_alerts: {
            type: 'boolean',
            description: 'Include unread web-research change alert counts per knowledge base (default true).',
          },
        },
      },
      async execute(args, signal) {
        const [graphs, alerts] = await Promise.all([
          client.listGraphs(signal).catch(() => null),
          args.include_alerts === false ? Promise.resolve(null) : client.getResearchAlerts(signal).catch(() => null),
        ]);
        let kbs = graphs?.data;
        if (!Array.isArray(kbs)) {
          const fallback = await client.listKnowledgeBases(signal);
          kbs = fallback?.knowledge_bases || fallback;
        }
        return { knowledge_bases: kbs, research_alerts: alerts };
      },
    }),

    makeTool({
      name: 'kgraph_query_kb',
      description: 'Search a k-graph-saas knowledge base (vector + hybrid retrieval) for relevant passages and document references.',
      parameters: {
        required: ['kb_id', 'query'],
        properties: {
          kb_id: { type: 'string', description: 'Knowledge base ID returned by kgraph_list_kbs.' },
          query: { type: 'string', description: 'Search query or question.' },
          file_name: { type: 'string', description: 'Optional file name filter.' },
        },
      },
      async execute(args, signal) {
        return client.queryKb(
          {
            kb_id: args.kb_id,
            query_text: args.query,
            file_name: args.file_name,
          },
          signal,
        );
      },
    }),

    makeTool({
      name: 'kgraph_subgraph',
      description: 'Query a Neo4j entity-relation subgraph from a Milvus knowledge base in k-graph-saas.',
      parameters: {
        required: ['kb_id'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
          node_label: { type: 'string', description: 'Entity keyword or "*" for overview (default "*").' },
          max_depth: { type: 'integer', description: 'Hop depth 1-3 (default 2).' },
          max_nodes: { type: 'integer', description: 'Maximum nodes to return 1-300 (default 80).' },
          exclude_chunk: { type: 'boolean', description: 'Exclude raw Chunk nodes (default true).' },
          file_id: { type: 'string', description: 'Optional file ID to restrict the subgraph.' },
        },
      },
      async execute(args, signal) {
        const raw = await client.getSubgraph(
          {
            kb_id: args.kb_id,
            node_label: args.node_label || '*',
            max_depth: Math.max(1, Math.min(3, Number(args.max_depth) || 2)),
            max_nodes: Math.max(1, Math.min(300, Number(args.max_nodes) || 80)),
            exclude_chunk: args.exclude_chunk !== false,
            file_id: args.file_id,
          },
          signal,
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
            type: n.type,
          })),
          edges: normalized.edges.map((e) => ({
            id: e.id,
            triple_id: e.tripleId,
            chunk_id: e.chunkId,
            source: e.source,
            target: e.target,
            relation: e.label,
          })),
        };
      },
    }),

    makeTool({
      name: 'kgraph_shortest_path',
      description: 'Find the shortest relationship path (1-8 hops) between two entities in a k-graph-saas knowledge graph, optionally returning Markdown source evidence.',
      parameters: {
        required: ['kb_id', 'start_entity', 'target_entity'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
          start_entity: { type: 'string', description: 'Start entity ID or exact/partial entity name.' },
          target_entity: { type: 'string', description: 'Target entity ID or exact/partial entity name.' },
          allow_reverse: { type: 'boolean', description: 'Allow traversing edges in reverse without flipping original arrows (default true).' },
          max_hops: { type: 'integer', description: 'Maximum hops 1-8 (default 8).' },
          file_id: { type: 'string', description: 'Optional file ID filter.' },
          include_evidence_markdown: { type: 'boolean', description: 'Also fetch verifiable Markdown evidence report from /api/graph/path-report (default true).' },
        },
      },
      async execute(args, signal) {
        const raw = await client.getSubgraph(
          {
            kb_id: args.kb_id,
            node_label: '*',
            max_depth: 3,
            max_nodes: 300,
            exclude_chunk: true,
            file_id: args.file_id,
          },
          signal,
        );
        const graph = normalizeGraphPayload(raw);
        const resolveNode = (query) => {
          const q = String(query || '').trim().toLowerCase();
          return (
            graph.nodes.find((n) => n.id.toLowerCase() === q || n.entityId.toLowerCase() === q)
            || graph.nodes.find((n) => n.name.toLowerCase() === q)
            || graph.nodes.find((n) => n.name.toLowerCase().includes(q))
          );
        };
        const startNode = resolveNode(args.start_entity);
        const targetNode = resolveNode(args.target_entity);
        if (!startNode || !targetNode) {
          return {
            found: false,
            error: `Could not locate ${!startNode ? `start entity "${args.start_entity}"` : `target entity "${args.target_entity}"`} in loaded subgraph (${graph.nodes.length} nodes).`,
          };
        }
        const path = findShortestPath(graph, startNode.id, targetNode.id, {
          allowReverse: args.allow_reverse !== false,
          maxHops: args.max_hops || 8,
          fileId: args.file_id,
        });
        if (!path) {
          return {
            found: false,
            start: { id: startNode.id, name: startNode.name },
            target: { id: targetNode.id, name: targetNode.name },
            message: 'No path found within hop limit in loaded subgraph.',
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
          evidence_markdown: evidenceMarkdown,
        };
      },
    }),

    makeTool({
      name: 'kgraph_evidence',
      description: 'Inspect original document chunks and line locations supporting a specific graph entity, triple, or chunk.',
      parameters: {
        required: ['kb_id', 'kind', 'record_id'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
          kind: { type: 'string', enum: ['entity', 'triple', 'chunk'], description: 'Graph record kind.' },
          record_id: { type: 'string', description: 'entity_id, triple_id, or chunk_id.' },
          limit: { type: 'integer', description: 'Max evidence items 1-20 (default 5).' },
        },
      },
      async execute(args, signal) {
        return client.getGraphEvidence(
          {
            kb_id: args.kb_id,
            kind: args.kind,
            record_id: args.record_id,
            limit: Math.max(1, Math.min(20, Number(args.limit) || 5)),
          },
          signal,
        );
      },
    }),

    makeTool({
      name: 'kgraph_research_workspace',
      description: 'Read a k-graph-saas topic research workspace: monitored web sources, change alerts, shared team memory notes, report runs, and 3D graph snapshots.',
      parameters: {
        required: ['kb_id'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
        },
      },
      async execute(args, signal) {
        return client.getResearchWorkspace(args.kb_id, signal);
      },
    }),

    makeTool({
      name: 'kgraph_research_create',
      description: 'Create a new k-graph-saas web research topic knowledge base from a research query (or submit a supplemental search to an existing kb_id).',
      parameters: {
        required: ['query'],
        properties: {
          kb_id: { type: 'string', description: 'Optional existing kb_id to supplement; omit to create a brand-new topic KB.' },
          name: { type: 'string', description: 'Topic KB name (required when creating a new topic).' },
          query: { type: 'string', description: 'Web research query.' },
          embedding_model_spec: { type: 'string', description: 'Embedding model spec for new Milvus KB (required when creating a new topic).' },
          count: { type: 'integer', description: 'Number of public web sources to collect (1-12, default 6).' },
          time_range: { type: 'string', enum: ['OneDay', 'OneWeek', 'OneMonth', 'OneYear'], description: 'Optional search freshness window.' },
        },
      },
      async execute(args, signal) {
        if (args.kb_id) {
          return client.submitResearchSearch(
            args.kb_id,
            { query: args.query, count: Number(args.count) || 6, time_range: args.time_range },
            signal,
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
            time_range: args.time_range,
          },
          signal,
        );
      },
    }),

    makeTool({
      name: 'kgraph_research_diff',
      description: 'Read research revision timeline or inspect a specific immutable webpage snapshot and line-by-line version diff.',
      parameters: {
        required: ['kb_id'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
          source_id: { type: 'string', description: 'Optional source ID when listing history.' },
          revision_id: { type: 'integer', description: 'If provided, fetch full snapshot & diff for this revision ID.' },
        },
      },
      async execute(args, signal) {
        if (args.revision_id) {
          return client.getResearchRevision(args.kb_id, args.revision_id, signal);
        }
        return client.getResearchHistory(args.kb_id, { source_id: args.source_id }, signal);
      },
    }),

    makeTool({
      name: 'kgraph_research_report',
      description: 'Read or export a version-cited research team report (JSON, Markdown, or printable HTML).',
      parameters: {
        required: ['kb_id', 'run_id'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
          run_id: { type: 'string', description: '32-char hex research team run ID.' },
          fmt: { type: 'string', enum: ['md', 'html'], description: 'Optional export format ("md" or "html"); omit for structured JSON.' },
        },
      },
      async execute(args, signal) {
        return client.getResearchReport(args.kb_id, args.run_id, args.fmt, signal);
      },
    }),

    makeTool({
      name: 'kgraph_frames',
      description: 'Read the live 3D entity-relation graph projection, fetch a historical frame by ID, or capture a new named snapshot.',
      parameters: {
        required: ['kb_id'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
          frame_id: { type: 'integer', description: 'Optional historical frame ID to inspect.' },
          capture_title: { type: 'string', description: 'If provided, capture and save a new snapshot with this title.' },
        },
      },
      async execute(args, signal) {
        if (args.capture_title) {
          return client.captureGraphFrame(args.kb_id, args.capture_title, signal);
        }
        return client.getResearchFrames(args.kb_id, args.frame_id, signal);
      },
    }),

    makeTool({
      name: 'kgraph_insights',
      description: 'Run GraphRAG community detection, PageRank hub ranking, cross-community bridge discovery, and Cognee-style graph health diagnostics.',
      parameters: {
        required: ['kb_id'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
        },
      },
      async execute(args, signal) {
        return client.getGraphInsights(args.kb_id, signal);
      },
    }),

    makeTool({
      name: 'kgraph_dual_retrieve',
      description: 'Search local graph facts and global communities. Check limited and snapshot before citing. Live triples include sources. Document candidates are not proof of a relationship.',
      parameters: {
        required: ['kb_id', 'query'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
          query: { type: 'string', description: 'Question or entity/theme query.' },
          mode: { type: 'string', enum: ['hybrid', 'local', 'global'], description: 'Retrieval mode (default "hybrid").' },
          max_entities: { type: 'integer', description: 'Max fused entities 1-50 (default 12).' },
          max_communities: { type: 'integer', description: 'Max global communities 1-20 (default 5).' },
          max_hops: { type: 'integer', description: 'Local neighborhood hop depth 1-3 (default 2).' },
          evidence_top_k: {
            type: 'integer', minimum: 0, maximum: 20,
            description: 'Also retrieve current document candidates. Default 0. May call configured embedding/reranking models; use only when requested. Incompatible with as_of.',
          },
          as_of: { type: 'string', format: 'date-time', description: 'Search the last saved snapshot at or before this ISO timestamp with timezone, never live data.' },
        },
      },
      async execute(args, signal) {
        if (args.as_of !== undefined && (typeof args.as_of !== 'string' || !args.as_of.trim())) {
          throw new Error('as_of must be a non-empty timestamp with timezone');
        }
        if (args.evidence_top_k !== undefined &&
            (!Number.isInteger(args.evidence_top_k) || args.evidence_top_k < 0 || args.evidence_top_k > 20)) {
          throw new Error('evidence_top_k must be an integer in [0, 20]');
        }
        if (args.as_of && args.evidence_top_k) throw new Error('as_of cannot include live evidence');
        return client.dualRetrieve(
          args.kb_id,
          {
            query: args.query,
            mode: args.mode || 'hybrid',
            max_entities: Math.max(1, Math.min(50, Number(args.max_entities) || 12)),
            max_communities: Math.max(1, Math.min(20, Number(args.max_communities) || 5)),
            max_hops: Math.max(1, Math.min(3, Number(args.max_hops) || 2)),
            evidence_top_k: args.evidence_top_k,
            as_of: args.as_of,
          },
          signal,
        );
      },
    }),

    makeTool({
      name: 'kgraph_evolution',
      description: 'Run Graphiti-style temporal knowledge graph evolution across saved snapshots: detect emerged/retired entities, invalidated relations, and fact conflicts/mutations.',
      parameters: {
        required: ['kb_id'],
        properties: {
          kb_id: { type: 'string', description: 'Milvus knowledge base ID.' },
          baseline_frame_id: { type: 'integer', description: 'Optional historical frame ID to compare against (defaults to most recent saved frame).' },
        },
      },
      async execute(args, signal) {
        return client.getResearchEvolution(args.kb_id, args.baseline_frame_id, signal);
      },
    }),
  ];
}

/**
 * Register all k-graph-saas tools into Cordis `ctx.tools` with automatic effect teardown.
 */
export function registerKGraphTools(ctx, client) {
  const tools = createKGraphTools(client);
  for (const tool of tools) {
    ctx.effect(() => ctx.tools.register(tool), `k-graph-saas: tool ${tool.name}`);
  }
  return tools.map((t) => t.name);
}
