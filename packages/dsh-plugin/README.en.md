# @k-graph-saas/dsh-plugin · DeepSeek Harness Plugin for k-graph-saas

Run **k-graph-saas** as the multi-tenant knowledge graph and topic-research backend inside [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) Web, Electron Desktop, and CLI profiles.

## Architecture

- **Host Plugin (`lib/index.js`)**:
  - Registers 13 native `dsh` Agent tools on `ctx.tools` for hybrid KB search, Neo4j subgraphs, 1–8 hop shortest-path evidence chains, GraphRAG community/health insights, dual-level RRF retrieval with sources for local triples, historical `as_of` snapshots, Graphiti temporal conflict radar, web research topics, revision diffs, cited team reports, and 3D graph frames.
  - Mounts an authenticated `/api/kgraph` BFF proxy on `ctx.webServer` (`auth: 'required'`) with strict upstream path allowlisting and host-side secret storage (`$DSH_HOME/k-graph-saas.json`, mode `0600`); raw API keys and JWTs are never returned to the browser.
- **Client UI Plugin (`lib/client.js`)**:
  - Contributes a global left-sidebar **Knowledge Graph** panel (`sidebar.panellist` + `main`).
  - Contributes a dockable right-sidebar session tab (`sidebarRightTabs` + `sidebar.right.pane.tab`) with one-click handoff of paths or entities into a new `dsh` conversation.

## Quick Start

```bash
# Install into the dsh web profile (Node.js >= 24 + pnpm)
npx @deepseek-ai/dsh plugin --profile web add ./packages/dsh-plugin

# Optional environment configuration (or configure directly inside the UI drawer)
export KGRAPH_API_URL="http://127.0.0.1:5050"
export KGRAPH_API_KEY="yxkey_your_full_access_api_key"

npx @deepseek-ai/dsh web
```

## Standard MCP Server (Agno / OpenClaw / Hermes-Agent / Pi / Claude Code / Cursor)

The same package builds a zero-dependency MCP (JSON-RPC 2.0 over stdio) server at `lib/mcp.js` (bin: `k-graph-saas-mcp`), reusing the exact 13 knowledge graph and research tools plus credential store without duplicating tool definitions:

**Source version 0.2.0**: use the matching backend and `node packages/dsh-plugin/lib/mcp.js` from the repository root. For `kgraph_dual_retrieve`, request up to 20 live document candidates with `evidence_top_k` (default 0; may call configured models), or search a saved snapshot with `as_of` (e.g. `2026-12-01T03:30:00Z`). Historical results describe saved topology, not a fact validity interval. The 0.1.0 image below does not forward these arguments. [Local GitNexus example](../../examples/code-evidence/README.md).

**Run MCP with Docker** (Linux amd64 / arm64). This starts only the stdio server, not the knowledge base backend. Pass `KGRAPH_API_KEY` and a container-reachable `KGRAPH_API_URL` through the client environment. On Docker Desktop, use `http://host.docker.internal:5050` for an API running on your host.

```bash
docker run --rm -i -e KGRAPH_API_URL -e KGRAPH_API_KEY ghcr.io/kriswuli006/k-graph-saas-mcp:0.1.0
```

Set the client command to `docker` and pass the remaining arguments individually. Keep `-i` without a TTY. The server waits for newline-delimited JSON-RPC on stdin.

**Run directly with Node.js:**

```json
{
  "mcpServers": {
    "k-graph-saas": {
      "command": "node",
      "args": ["./packages/dsh-plugin/lib/mcp.js"],
      "env": {
        "KGRAPH_API_URL": "http://127.0.0.1:5050",
        "KGRAPH_API_KEY": "yxkey_your_api_key"
      }
    }
  }
}
```

## Build & Test

```bash
cd packages/dsh-plugin
npm install
npm run build
npm test
```
