# K-Graph SaaS · Self-hosted GraphRAG for teams

Maintained by [kris](https://github.com/KrisWuli006) · [中文](README.md) · Upstream baseline: [xerrors/Yuxi](https://github.com/xerrors/Yuxi) (`2e8b436`, MIT License; see [Upstream Baseline and Additions](#upstream-baseline-and-additions))

**Ask a question across documents, follow the relationships, and check the source for each step.** K-Graph SaaS is a multi-tenant knowledge graph platform you can deploy with Docker. It extracts entities and relationships from PDFs, Word files and web pages, then combines Neo4j graph queries with Milvus vector search for document Q&A.

[Documentation](https://kriswuli006.github.io/k-graph-saas/) · [Offline demo](examples/evidence-walk/README.md) · [Compare three answers](examples/evidence-walk/results.md) · [Docker quick start](#quick-start) · [Screenshots](#feature-showcase) · [MCP server](packages/dsh-plugin/README.en.md)

[![License](https://img.shields.io/github/license/KrisWuli006/k-graph-saas.svg?logo=github)](LICENSE)
[![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat&logo=docker&logoColor=ffffff)](docker-compose.yml)
[![Python](https://img.shields.io/badge/Python-3.12%20%7C%203.13-3776AB?logo=python&logoColor=white)](backend/pyproject.toml)
[![Vue](https://img.shields.io/badge/Vue-3-42B883?logo=vuedotjs&logoColor=white)](frontend/package.json)

![k-graph-saas home](docs/public/showcase/home.png)

<details>
<summary><strong>Sign in, start a conversation and open a graph</strong></summary>

![Sign in](docs/public/showcase/login.png)

Choose an editable prompt. Nothing is sent until you confirm in the conversation. Outside an editor, press <kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>K</kbd> to search conversations and workspace files.

![New conversation and starter prompts](docs/public/showcase/start.png)

Open the graph directly from a readable local knowledge base card, launch **Web research** from the catalog header to build a topic library from a question, and inspect unread web-change alert badges on each card.

![Knowledge base catalog and web research entry](docs/public/showcase/catalog.png)

</details>

## Follow a three-hop evidence trail

**Which customer might be affected if the upstream index stops updating?** In the [fictional incident](examples/evidence-walk/results.md), the evidence spans three records:

| From | Relationship | Source |
| --- | --- | --- |
| Tidal Index | Feeds Estuary Sync | [Service catalog, line 4](examples/evidence-walk/sources/01-service.md?plain=1#L4) |
| Estuary Sync | Feeds Shoreline Dashboard | [Handoff, line 3](examples/evidence-walk/sources/02-handoff.md?plain=1#L3) |
| Shoreline Dashboard | Delivered to Egret Logistics | [Customer delivery, line 3](examples/evidence-walk/sources/03-customers.md?plain=1#L3) |

Egret Logistics is a customer to check with, not a confirmed outage. A [meeting record](examples/evidence-walk/sources/04-incident.md?plain=1#L4) alone does not establish that this customer uses North Bay Inventory, so the third question remains unanswered. The source records are in Chinese.

Run the comparison from the repository root with Node.js 22+. No Docker, model or API key is needed for this example.

```sh
node examples/evidence-walk/compare.mjs
```

The example compares the top three lines from TF-IDF retrieval with a path through explicit relationships. Add `--top-k 9` to retrieve all nine lines and the text baseline also finds the complete chain. This is not a benchmark of online model performance.

**Try your own data:** [Create a Milvus knowledge base](docs/intro/knowledge-base.md), index your documents, then [configure the extraction model and start a graph build](docs/advanced/knowledge-base-graph.md#构建知识图谱). Uploading a file alone does not build the graph.

**Check a graph result against a document or past snapshot.** [Dual retrieval](packages/dsh-plugin/README.en.md) returns one source per live local relationship. Add document candidates with `evidence_top_k`, or use `as_of` to search the most recent snapshot saved by that time. [Pair a business query with a local GitNexus symbol lookup](examples/code-evidence/README.md).

## What k-graph-saas Can Do

k-graph-saas is built for teams that need control over their data, models, and permissions:

- **Build knowledge-based Q&A**: Upload documents or collect public web topics, parse and chunk them, build Milvus vector indexes, and let agents answer questions with verifiable references.
- **Explore knowledge graphs, communities, and dual-level retrieval**: Extract entities and relationships into Neo4j, run 1–8 hop shortest-path analysis with source verification, inspect GraphRAG-style semantic communities, PageRank hubs, cross-community bridges, and Cognee-style 0–100 graph health scores, and run LightRAG-style Local + Global RRF dual-level graph retrieval.
- **Monitor web research, timelines, and fact conflicts**: Create topic libraries from research questions, subscribe to public web pages on fixed schedules, inspect immutable snapshot timelines and line-by-line diffs, remove failed sources without history, and track Graphiti-style temporal graph evolution and fact mutations/conflicts across snapshots.
- **Produce cited team reports and 3D intelligence views**: Maintain shared research memory, run three independent researchers plus an editor to export version-cited Markdown or printable HTML reports, and compare 3D entity-graph snapshots over time.
- **Connect an MCP client**: The [stdio MCP server](packages/dsh-plugin/README.en.md) exposes 13 tools for graph queries and research.
- **Embed inside DeepSeek Harness (`dsh`)**: Install [`@k-graph-saas/dsh-plugin`](packages/dsh-plugin/README.en.md) to expose 13 native Agent tools, an authenticated Host BFF proxy, and 2D/3D GraphRAG and intelligence UI panels directly inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Web and Desktop apps.
- **Work with agents and files**: Reference a knowledge base, file, or Skill with `@` in chat, review tool calls, approve writes, and preview or download the resulting files from the sandbox workspace.
- **Manage team access and quality**: Control access by user, department, and sharing scope, and evaluate RAG retrieval and answer quality (complete agent evaluation is available via the Public API; see [agent evaluation](docs/agents/agent-evaluation.md)).

[See screenshots of all eight modules](#feature-showcase).

## Tech Stack

| Layer | Technologies |
| --- | --- |
| Frontend | Vue 3 · Vite · Ant Design · G6 |
| Backend | FastAPI · LangGraph · ARQ worker |
| Storage | PostgreSQL · Redis · MinIO · Milvus · Neo4j |
| Document processing | MinerU · PaddleOCR · RapidOCR |
| Deployment | Docker Compose |

## Quick Start

> Upgrading an existing instance? This branch requires business v2 and knowledge v4. Back up first and follow the [explicit migration steps](docs/advanced/deployment.md#专题研究表升级). Startup does not upgrade existing databases.

k-graph-saas starts with Docker Compose and the Container sandbox by default. Each agent run uses a temporary container while workspace files persist. No separate KVM node is required.

### Prerequisites

Install Git, [Docker Engine](https://docs.docker.com/get-docker/), and Docker Compose v2, and prepare a working LLM API. On macOS or Windows, use Docker Desktop in Linux container mode and allow access to the project directory.

This guide describes the current `k-graph-saas` main branch, evolved from the Yuxi 0.8 architecture. It requires a fresh deployment with separate data directories and provides no automatic upgrade of older databases, indexes, or file layouts. See the [upstream 0.8.0 baseline notes](docs/develop-guides/releases/0.8.0.md).

Container shares the host kernel and suits local evaluation and trusted single-tenant workloads. For VM isolation or persistent user environments, select Cube in the [quick start](docs/intro/quick-start.md) and prepare a Linux/KVM execution node.

### 1. Get the Code and Initialize

```bash
git clone https://github.com/KrisWuli006/k-graph-saas.git
cd k-graph-saas
./scripts/init.sh
```

On Windows, run `.\scripts\init.ps1` in PowerShell. The script prompts for a SiliconFlow API Key, generates independent application secrets, a runner authentication token, and an instance identifier, then prepares base images. Configure other model providers after signing in. Keep existing secrets when reusing `.env`; to switch to Container, set `SANDBOX_BACKEND=container` and rerun initialization.

### 2. Start Services

```bash
docker compose --profile container config --quiet
docker compose --profile container up --build -d
```

The `container` profile builds the sandbox image and starts its runner. Sandbox networking is disabled by default; see [Container sandbox](docs/advanced/container-sandbox.md) for configuration and limitations.

### 3. Verify the Deployment

```bash
docker compose --profile container ps
curl --fail http://localhost:5050/api/system/ready
```

Once `status` is `ready`, open [http://localhost:5173](http://localhost:5173), initialize the superadmin account, and sign in. Ask an agent to create `hello.txt`, then verify its contents in the workspace; see the [quick start](docs/intro/quick-start.md) for the full check. API documentation is available at [http://localhost:5050/docs](http://localhost:5050/docs).

## Documentation

- [Project overview](docs/intro/project-overview.md): Capabilities, concepts, and system boundaries.
- [Quick start](docs/intro/quick-start.md): Choose a sandbox and start a development environment.
- [Command-line client](docs/intro/cli.md): Sign in, chat, send attachments, and query knowledge bases.
- [Public Agent API quick start](docs/intro/agents-api-quickstart.md): Create sessions, submit messages, and read results from external applications.
- [Model configuration](docs/intro/model-config.md): Connect chat, embedding, and rerank models.
- [Knowledge base tutorial](docs/intro/knowledge-base.md): Create knowledge bases and verify retrieval.
- [Agent development](docs/agents/agents-config.md): Configure agents, tools, and extensions.
- [Production deployment](docs/advanced/deployment.md): Deployment, upgrades, backups, and troubleshooting.
- [Changelog](docs/develop-guides/changelog.md): Published changes.

## Feature Showcase

These screenshots use the **kris** demo account and sample data to show a workflow from document ingestion to report delivery.

### 01 · Unified Agent Workspace

Reference local knowledge bases, web-researched topic libraries, personal files, or extension Skills in the same chat interface. View live task execution status and receive answers or generated files directly in the conversation.

- Use `@` to quickly reference knowledge bases, files, and specific Skills.
- View task breakdowns, tool execution status, and context token usage.
- Preview and download generated artifacts.

![k-graph-saas · Agent workspace](docs/public/showcase/workbench.png)

<details>
<summary><strong>More screenshots: conversations, execution status, and human approval</strong></summary>

**Long-running task status and execution tracking**

While complex tasks run asynchronously in the background, the interface shows the agent's reasoning progress, plans, subtask status, and tool logs in real time, making long-running work visible rather than leaving users waiting without feedback.

![k-graph-saas · Execution status and model usage](docs/public/showcase/execution.png)

**Human approval and delivery cards**

The default approval mode requires confirmation for command execution and file writes outside the current Project; writes inside the Project proceed without approval. Fully trusted mode disables these approvals. Delivery cards let users preview or save files when a task finishes.

![k-graph-saas · File write approval](docs/public/showcase/approval.png)

</details>

### 02 · Knowledge Bases and RAG

Manage team documents and web-researched sources together in structured knowledge bases. Each Milvus library provides five integrated tabs (**Files, Retrieval, Knowledge Graph, Research, Evaluation**), with file lists and counts syncing automatically after research ingestion.

- Manage files, directories, and creator metadata centrally, with live parsing progress, chunk details, and token statistics.
- Configure Embedding and Rerank algorithms, and test and tune multiple retrieval paths directly in the management interface.
- Use built-in RAG evaluation tools and real Q&A datasets to measure retrieval and answer quality.

![k-graph-saas · Knowledge base files and creators](docs/public/showcase/knowledge.png)

<details>
<summary><strong>More screenshots: ingestion, retrieval, and evaluation</strong></summary>

**Document parsing and chunk management**

Support common formats including PDF, Word, PowerPoint, Excel, and Markdown. MinerU and PaddleOCR cloud services, optional self-hosted MinerU, and lightweight RapidOCR extract text, images, and tables for chunking and vector retrieval.

![k-graph-saas · Document chunks and source text](docs/public/showcase/chunks.png)

**Knowledge base types and external sources**

Alongside the built-in local vector knowledge base, k-graph-saas connects to external knowledge services such as Dify and Notion. A unified retriever makes them available to agents.

![k-graph-saas · Knowledge base types](docs/public/showcase/sources.png)

**Retrieval testing and reranking**

An interactive retrieval testing workspace lets you enter a query and inspect initial embedding similarity scores, hybrid retrieval results, and score changes after reranking, making recall quality easier to verify.

![k-graph-saas · Retrieval and reranking](docs/public/showcase/retrieval.png)

**RAG evaluation**

Build benchmark Q&A datasets and run batch retrieval recall evaluations. With reference answers and a judge model, evaluate answer correctness to identify knowledge gaps and configuration weaknesses.

![k-graph-saas · Evaluation datasets and runs](docs/public/showcase/evaluation.png)

Automatically generate single-hop and multi-hop Q&A pairs.

![k-graph-saas · Vector-based question generation](docs/public/showcase/qa-generation.png)

![k-graph-saas · Graph-assisted question generation](docs/public/showcase/qa-graph.png)

![k-graph-saas · Per-question evaluation](docs/public/showcase/results.png)

</details>

### 03 · Knowledge Graphs and Relationships

In **Knowledge base → Knowledge graph → Path analysis**, click two entities or search by name. In this sample, three steps connect a dairy farm to a store through purchase, loading, and delivery records.

- Find the shortest path in the loaded subgraph. Play the steps or select one to highlight its relationship. Filter by file or traverse in reverse without changing the original arrows.
- Select a node or relationship to inspect its sources. Open a source to locate the original passage and line numbers.
- Export a Markdown snapshot of indexed excerpts without a model. These may differ from the original formatting. Only **Explain path** sends relationships and up to 1,200 characters from each indexed chunk to the default model. Both export and explanation support 1–8 steps.

![k-graph-saas · Path analysis and source evidence](docs/public/showcase/graph-path.png)

<details>
<summary><strong>More screenshots: graph construction and entity relationships</strong></summary>

**Node details and multiple sources**

![k-graph-saas · Inspecting a node across documents](docs/public/showcase/graph.png)

**Step-by-step explanation and source location**

These examples use synthetic documents and a local model replay. Compare the explanation with the highlighted passage in the source document.

![k-graph-saas · Explanation alongside the excerpt](docs/public/showcase/graph-narration.png)

![k-graph-saas · Highlighted passage in the original document](docs/public/showcase/graph-source.png)

**Graph construction and index status**

After an administrator submits a build job for indexed Milvus document chunks, the system extracts entities and relationships and writes them to Neo4j. Document parsing does not automatically start graph construction. View entity and relationship counts and background job progress.

![k-graph-saas · Graph indexing status](docs/public/showcase/graph-build.png)

**Entity relationships**

This example connects suppliers, incoming inspections, production batches, and sales records in a food traceability graph.

![k-graph-saas · Entity relationships](docs/public/showcase/graph-overview.png)

</details>

### 04 · Research, Timelines and Live Intelligence

Use **Knowledge bases → Web research** to turn a question into a new topic library (with upfront provider validation), or open the **Research** tab inside any existing Milvus library.

- **Scheduled page monitoring**: Configure hourly, 6-hour, daily, or weekly checks, trigger manual rechecks, and remove failed or pending sources that have no revision history to free quota.
- **Immutable timelines and version diffs**: Replay saved snapshots, compare line-by-line page differences, and acknowledge unread change alerts from the catalog.
- **Shared memory and cited team reports**: Curate shared research notes and run three independent research roles plus an editor to export version-cited Markdown or printable HTML reports.
- **3D graph and intelligence dashboard**: **Knowledge graph → 3D** supports rotation, zoom, and entity selection; **Research → Intelligence dashboard** highlights recent changes and compares saved graph snapshots over time. Graph extraction is started separately; see the [research guide](docs/advanced/knowledge-base-graph.md#全网研究与情报大屏).

**Four cross-library views.** Use Explore to select up to four readable libraries without merging same-name entities. Research opens topics and their sources; Intelligence links a change to its revision and cited reports; Memories filters shared notes by text, library and category. In a single 2D graph you can expand a type group, compare saved dates, or export a verified path as an offline HTML story and print all steps to PDF. RSS/Atom and GitHub Releases use an explicitly selected feed reader; existing web subscriptions keep their original reader.

![k-graph-saas · Live intelligence dashboard](docs/public/showcase/research-screen.png)

<details>
<summary><strong>Topic creation, history, reports and 3D exploration</strong></summary>

This fictional cold-chain example uses local search, embedding and chat replays. Configure providers before using these features.

![Explore two libraries](docs/public/showcase/hub-explore.png)

![Filter shared memories](docs/public/showcase/hub-memories.png)

![Compare saved 2D graph snapshots](docs/public/showcase/hub-history.png)

![Offline three-hop evidence story](docs/public/showcase/hub-story.png)

![k-graph-saas · Create a topic from a question](docs/public/showcase/research-create.png)

![k-graph-saas · Collected sources and indexing status](docs/public/showcase/research-imported.png)

![k-graph-saas · Source timeline and version comparison](docs/public/showcase/research-timeline.png)

![k-graph-saas · Shared memory and research roles](docs/public/showcase/research-team.png)

![k-graph-saas · A report with versioned citations](docs/public/showcase/research-report.png)

![k-graph-saas · 3D view of the current subgraph](docs/public/showcase/research-space.png)

</details>

### 05 · DeepSeek Harness Native Plugin (`@k-graph-saas/dsh-plugin`)

Use [`packages/dsh-plugin`](packages/dsh-plugin/README.en.md) to run `k-graph-saas` as a remote multi-tenant knowledge graph and research backend directly inside [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) Web and Electron Desktop apps:

- **Host tools and authenticated proxy**: Registers 13 native `dsh` Agent tools (KB search, Neo4j subgraphs, 1–8 hop shortest-path evidence, GraphRAG communities & health diagnostics, LightRAG dual-level RRF retrieval, Graphiti temporal conflict radar, web research, revision diffs, cited reports, and 3D frames) and mounts an allowlisted `/api/kgraph` BFF proxy on `ctx.webServer`; credentials stay in `$DSH_HOME/k-graph-saas.json` (`0600`) and never reach the browser.
- **Dual-surface browser UI**: Adds a full-canvas **Knowledge Graph** panel to the left navigation sidebar and a dockable session tab to the right sidebar, with one-click handoff of paths and entities into a new `dsh` conversation.

```bash
npx @deepseek-ai/dsh plugin --profile web add ./packages/dsh-plugin
npx @deepseek-ai/dsh web
```

![k-graph-saas path analysis and AI explanation inside DeepSeek Harness](docs/public/showcase/dsh-plugin-path.png)

![k-graph-saas 3D graph frame diff and intelligence dashboard inside DeepSeek Harness](docs/public/showcase/dsh-plugin-3d.png)

### 06 · Multi-Agent Execution and Extensions

Combine models, prompts, knowledge bases, external tools, and specialized sub-agents in a single agent. For complex tasks, the main agent plans and delegates work while multiple SubAgents execute asynchronously in parallel. Skills and MCP provide additional capabilities.

- Configure the agent's base model, connected knowledge bases, tool access, and system prompt.
- Run multiple SubAgents asynchronously in parallel for deep research, data analysis, or content generation.
- Use native support for Skills extensions and MCP (Model Context Protocol).

![k-graph-saas · Agent management](docs/public/showcase/agents.png)

<details>
<summary><strong>More screenshots: agent configuration, sub-agents, and extensions</strong></summary>

**Agent configuration and behavior customization**

Modular configuration lets you combine models, knowledge bases, custom Tools, MCP services, initial prompts, and sub-agents. Configure sharing visibility within departments or teams as needed.

![k-graph-saas · Agent configuration](docs/public/showcase/agent-config.png)

**Parallel sub-agent execution**

The main agent can break a complex, multi-step task into independent assignments and dispatch specialized SubAgents in parallel—for example, researching regulations in different domains or writing separate report chapters. Their results are collected and summarized when they finish.

![k-graph-saas · Agent collaboration](docs/public/showcase/delegation.png)

**Skills, MCP, and ecosystem extensions**

Connect and manage Skills and external MCP servers in one place, with role-specific permissions and access scopes. Progressive disclosure dynamically resolves and loads tools when they are needed. Online Skill installation supports skills.sh and the ModelScope community.

![k-graph-saas · Skills](docs/public/showcase/skills.png)

View and edit Skills online.

![k-graph-saas · Skill editor](docs/public/showcase/skill-editor.png)

Configure Skill permissions and dependencies.

![k-graph-saas · Skill permissions and dependencies](docs/public/showcase/skill-access.png)

Built-in tool list.

![k-graph-saas · Built-in tools](docs/public/showcase/tools.png)

</details>

### 07 · Sandbox Workspace and File Artifacts

Agents can read and write files through sandbox tools. Beyond answering questions in chat, agents can turn research and analysis into Markdown documents, spreadsheets, HTML pages, or executable code that users can view and download from the workspace.

- Limit the files tools can access through the sandbox.
- Generate illustrated reports, data analysis charts, web pages, and other artifacts.
- Preview supported file formats in the browser and download files as an archive.

![k-graph-saas · Workspace with an HTML report](docs/public/showcase/workspace.png)

<details>
<summary><strong>More screenshots: file management, online preview, and task delivery</strong></summary>

**Workspace file management**

Visually manage files read and produced in the workspace during task execution. Directory hierarchies, file types, and sizes are displayed clearly, making intermediate artifacts easier to reuse across conversations.

![k-graph-saas · Workspace files](docs/public/showcase/files.png)

**Online preview for HTML, PDF, charts, and code**

Render and interact with generated reports, HTML visualizations, images, charts, and scripts in the browser's built-in previewer without downloading them first. Markdown files can also be edited and saved online.

![k-graph-saas · Markdown preview](docs/public/showcase/preview.png)

**File delivery in conversations**

When a task finishes, structured delivery cards appear in the conversation with file summaries, formats, and action buttons. Open a preview or save files locally.

![k-graph-saas · File delivery cards](docs/public/showcase/delivery.png)

</details>

### 08 · Team Governance and Operations

Built for collaboration across teams and enterprises. Administrators centrally manage members and departments, configure model credentials and API Keys, and monitor platform operations and usage metrics through dashboards.

- Configure access and management permissions for resources such as knowledge bases and agents by user, department, and sharing scope.
- Centrally configure models from multiple providers and manage API Key credentials.
- Track usage, request trends, and resource load to support stable operations.

![k-graph-saas · Knowledge base permissions](docs/public/showcase/permissions.png)

<details>
<summary><strong>More screenshots: permissions, models, and operational data</strong></summary>

**Users, departments, and fine-grained permissions**

User, department, and resource sharing scopes control access to and management of knowledge bases and agents. Sandbox workspaces are isolated by user.

![k-graph-saas · Users and departments](docs/public/showcase/members.png)

**Model providers and centralized credentials**

Connect providers including OpenAI, Anthropic, DeepSeek, Qwen, and OpenAI-compatible self-hosted endpoints such as vLLM. Maintain API Key credentials centrally and assign model capabilities while keeping secrets hidden from ordinary members.

![k-graph-saas · Model providers](docs/public/showcase/providers.png)

**Dashboard and system monitoring**

Operational dashboards show session, model and tool calls, token usage, and VM statistics to support capacity planning and cost tracking.

![k-graph-saas · System overview](docs/public/showcase/dashboard.png)

![k-graph-saas · Usage and resource metrics](docs/public/showcase/usage.png)

</details>

## Contributing

Issues, documentation improvements, bug fixes, and new features are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the development workflow and the [contribution guide](docs/develop-guides/contributing.md) for the full guidelines.

Thanks to all contributors for supporting this project!

<a href="https://github.com/KrisWuli006/k-graph-saas/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=KrisWuli006/k-graph-saas&max=100&columns=10" />
</a>

## Upstream Baseline and Additions

- **Upstream provenance and license**: The initial commit `31075bd` of `k-graph-saas` is derived from [xerrors/Yuxi](https://github.com/xerrors/Yuxi) at commit `2e8b436` (2026-11-06, MIT License). Both trees contain 2,292 files, with 2,260 identical files and the original [LICENSE](LICENSE) (`Copyright (c) 2025 Yuxi Project Contributors`) preserved verbatim. History was not imported via a GitHub fork and existing commits are not rewritten; the exact baseline commit is documented here for independent verification.
- **Additions over upstream**:
  - **Knowledge graph evidence and path analysis** (`5dc15d6`, `2cff509`): visible-subgraph shortest path analysis, step-by-step highlighting, source document navigation, evidence-only Markdown export, optional AI narration, and UI navigation updates.
  - **Research workbench** (knowledge schema v3): topic-scoped knowledge base creation, public web source deduplication and scheduled change monitoring, revision timeline and line-by-line diffs, removable failed sources without history, shared research notes, multi-role cited reports (Markdown/HTML export), and 3D entity-graph snapshots with frame comparison.
  - **GraphRAG insights, dual-level retrieval, and temporal conflict radar** (`/api/graph/insights`, `/api/graph/dual-retrieve`, `/api/knowledge/research/{kb_id}/evolution`): deterministic Label Propagation communities, PageRank hubs and cross-community bridge entities, 0–100 graph health diagnostics, Local + Global RRF dual-level graph retrieval, and cross-frame fact mutation/drift detection.
  - **DeepSeek Harness native plugin** (`packages/dsh-plugin`): provides `@k-graph-saas/dsh-plugin` (13 native Host tools, allowlisted `/api/kgraph` BFF proxy, and Web/Desktop main-panel + dockable right-sidebar UI) to embed `k-graph-saas` graph reasoning, GraphRAG insights, and live intelligence directly inside DeepSeek Harness.
  - **Unified package and CLI entrypoints** (`b00e464`, `3f433c4`): backend package renamed to `k_graph_saas`, CLI and documentation entrypoints aligned to `k-graph-saas`.
- **Intentional compatibility retentions**: Environment variables (`YUXI_*`), Public API field prefixes (`yuxi.*`), and existing Cube/Sandbox template names remain unchanged to preserve deployment and protocol compatibility. If you prefer to track upstream releases directly, use [xerrors/Yuxi](https://github.com/xerrors/Yuxi).
- **Verification boundary**: Changes are verified with engineering contract checks, backend unit and real PostgreSQL/HTTP integration tests, frontend unit/lint/build checks, and documentation builds. External web search, fetch, and LLM calls in automated tests use controlled fixtures and do not substitute for live provider validation.

---

k-graph-saas is built on and draws on the following open-source projects:

- [Yuxi](https://github.com/xerrors/Yuxi): Upstream codebase baseline (commit `2e8b436`, MIT License).
- [LightRAG](https://github.com/HKUDS/LightRAG): Early graph construction and retrieval ideas.
- [DeepAgents](https://github.com/langchain-ai/deepagents): Deep agent framework.
- [DeerFlow](https://github.com/bytedance/deer-flow): Sandbox agent architecture ideas.
- [RAGFlow](https://github.com/infiniflow/ragflow): Document chunking strategies.
- [LangGraph](https://github.com/langchain-ai/langgraph): Agent orchestration foundation.
- [QwenPaw](https://github.com/agentscope-ai/QwenPaw): Model configuration and personal file area design.

## License

k-graph-saas itself is licensed under the MIT License. See [LICENSE](LICENSE) for details. Third-party components included through Docker Compose retain their own licenses. Before redistribution or commercial deployment, check the upstream licenses and source-code obligations for the actual image versions you use; see the [production deployment guide](docs/advanced/deployment.md) for the relevant boundaries.
