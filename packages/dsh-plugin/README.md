# @k-graph-saas/dsh-plugin · DeepSeek Harness 知识图谱与情报插件

将 **k-graph-saas** 作为后端多租户知识图谱与专题研究服务，直接嵌入 [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) 的 Web / Electron 桌面端与 CLI 运行时。

## 融合架构（Route C）

- **Host 侧（`lib/index.js`）**：
  - 向 `ctx.tools` 注册 13 个原生 Agent 工具，让 DeepSeek Harness 对话中的模型直接检索知识库、查询 Neo4j 子图、分析 1–8 跳最短路径与原文证据、执行GraphRAG 社区洞察与带关系出处的 LightRAG 双层融合检索、按截止时间读取历史帧、追踪 Graphiti 时序事实冲突、发起全网研究、查看网页版本 Diff、导出带引用的研究报告与读取 3D 图谱历史帧。
  - 向 `ctx.webServer` 注册受鉴权保护的 `/api/kgraph` BFF 代理路由（`auth: 'required'`），仅放行白名单路径并由 Host 注入凭据；API Key / JWT 仅保存在 `$DSH_HOME/k-graph-saas.json`（权限 `0600`），浏览器端不接触明文凭据。
- **Client UI 侧（`lib/client.js`）**：
  - 在 `dsh` 左侧导航注册 **「知识图谱」主面板**（`sidebar.panellist` + `main`）。
  - 在 `dsh` 对话右侧栏注册可停靠的 **「知识图谱」标签页**（`sidebarRightTabs` + `sidebar.right.pane.tab`），边对话边查实体、路径证据与 3D 情报大屏，并支持一键将路径或实体追问发送到新对话。

![DeepSeek Harness 中的路径分析与 AI 讲解](../../docs/public/showcase/dsh-plugin-path.png)

![DeepSeek Harness 中的 3D 图谱历史帧对比与团队情报大屏](../../docs/public/showcase/dsh-plugin-3d.png)

## 快速安装与使用

### 1. 确保 `k-graph-saas` 后端已启动

默认地址为 `http://127.0.0.1:5050`（见仓库根目录 [README.md](../../README.md) 的 Docker Compose 启动步骤）。

### 2. 安装插件到 DeepSeek Harness (`dsh`)

```bash
# 安装插件包到 dsh 的 web profile（需 Node.js >= 24 与 pnpm）
npx @deepseek-ai/dsh plugin --profile web add ./packages/dsh-plugin

# 启动 DeepSeek Harness Web UI
npx @deepseek-ai/dsh web
```

也可通过环境变量预配置连接（优先级：界面保存的 `$DSH_HOME/k-graph-saas.json` > 环境变量 > `cordis.patch.yml`）：

```bash
export KGRAPH_API_URL="http://127.0.0.1:5050"
export KGRAPH_API_KEY="yxkey_your_full_access_api_key"
npx @deepseek-ai/dsh web
```

打开 `dsh web` 后，在左侧导航点击 **「知识图谱」** 即可完成连接配置并使用以下工作台：

1. **2D 图谱与证据**：实体关键词过滤、缩放拖拽、点击实体/关系查看来源分块证据。
2. **图谱洞察 · GraphRAG**：社区聚类、PageRank 枢纽、跨社区桥梁、0–100 健康体检、LightRAG 双层融合检索与 Graphiti 时序冲突雷达。
3. **3D 实体图谱**：360° 鼠标拖拽球面透视图谱与滚轮缩放。
4. **路径分析**：1–8 跳最短路径查找（支持逆向遍历且不翻转原箭头）、逐步高亮播放、导出 Markdown 证据、AI 讲解路径与一键发送到 `dsh` 对话。
5. **全网研究与时间轴**：新建专题知识库、补充全网检索、订阅公开网页与检查频率、移除无历史版本的失败来源、查看不可变快照与逐行 Diff。
6. **团队记忆与情报大屏**：管理共享研究记忆、运行三研究员 + 主编带版本引用报告（Markdown/HTML 导出）、保存与对比 3D 图谱历史帧增删变化。

## 注册的 Agent 工具一览

| 工具名 | 能力 |
|---|---|
| `kgraph_list_kbs` | 列出可见知识库与未读变化提醒 |
| `kgraph_query_kb` | 向量与混合检索知识库片段 |
| `kgraph_subgraph` | 查询 Neo4j 实体关系子图 |
| `kgraph_shortest_path` | 1–8 跳最短路径分析并可选导出 Markdown 证据 |
| `kgraph_evidence` | 按实体、三元组或分块查原文出处 |
| `kgraph_research_workspace` | 查看专题来源、提醒、记忆、报告与图谱快照 |
| `kgraph_research_create` | 按问题新建专题库或补充全网检索 |
| `kgraph_research_diff` | 读取版本时间轴与单次快照逐行差异 |
| `kgraph_research_report` | 读取或导出研究团队报告（JSON / MD / HTML） |
| `kgraph_frames` | 读取实时 3D 图谱、历史帧或保存新快照 |
| `kgraph_insights` | GraphRAG 社区发现、PageRank 枢纽、跨社区桥梁与图谱健康体检 |
| `kgraph_dual_retrieve` | Local 实体关系 + Global 社区主题 RRF 检索；可显式开启当前文档候选，或按 `as_of` 读取历史快照 |
| `kgraph_evolution` | Graphiti 风格跨历史帧时序演化与事实冲突/目标漂移雷达 |

## 标准 MCP Server（接入 Agno / OpenClaw / Hermes-Agent / Pi / Claude Code / Cursor）

本包同时构建并导出零外部运行时依赖的标准 MCP（JSON-RPC 2.0 over stdio）服务端 `lib/mcp.js`（bin：`k-graph-saas-mcp`），直接复用上述全部 **13 个**图谱与研究工具及凭据存储规则，不产生重复工具定义：

**源码版 0.2.0**：配合相同版本的后端，从仓库根目录运行 `node packages/dsh-plugin/lib/mcp.js`。给 `kgraph_dual_retrieve` 设置 `evidence_top_k` 可额外读取当前文档（默认 0，最多 20，可能调用模型）；或只传 `as_of` 读取历史帧。下方 0.1.0 镜像不转发这两个参数。[查询示例及边界](../../docs/advanced/knowledge-base-graph.md#双层检索与历史截止时间) · [与 GitNexus 联查](../../examples/code-evidence/README.md)

**用 Docker 运行 MCP**（Linux amd64 / arm64）。这只启动 stdio 服务，不包含知识库后端。让 MCP 客户端从本机环境传入 `KGRAPH_API_KEY` 和容器可访问的 `KGRAPH_API_URL`。Docker Desktop 访问宿主机上的 API 时可用 `http://host.docker.internal:5050`，不要填容器自身的 `127.0.0.1`。

```bash
docker run --rm -i -e KGRAPH_API_URL -e KGRAPH_API_KEY ghcr.io/kriswuli006/k-graph-saas-mcp:0.1.0
```

将 `docker` 设为客户端命令，后面的参数逐项填入 `args`；保留 `-i`，不要加 `-t`。直接在终端运行时，进程会等待一行一条的 JSON-RPC 消息。

- **通用 MCP 配置（OpenClaw / Hermes-Agent / Pi / Claude Code / Cursor）**：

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

- **Agno Python Agent（`MCPTools`）**：

```python
from agno.agent import Agent
from agno.tools.mcp import MCPTools

async with MCPTools(
    "node ./packages/dsh-plugin/lib/mcp.js",
    env={"KGRAPH_API_URL": "http://127.0.0.1:5050", "KGRAPH_API_KEY": "yxkey_your_api_key"},
) as kgraph_mcp:
    agent = Agent(tools=[kgraph_mcp])
```

## 本地开发与构建

```bash
cd packages/dsh-plugin
npm install
npm run build
npm test
```
