# K-Graph SaaS · GraphRAG 企业知识库与知识图谱

维护者：[kris](https://github.com/KrisWuli006) · [English](README.en.md) · 上游基线：[xerrors/Yuxi](https://github.com/xerrors/Yuxi)（`2e8b436`，MIT License，详见[上游基线与功能差异](#上游基线与功能差异)）

**一个系统停了，哪些客户可能受影响？** K-Graph SaaS 把分散在 PDF、Word 和网页里的实体与关系连成知识图谱，结合 Neo4j 图查询和 Milvus 向量检索，让团队沿着每一跳核对原文。支持多租户和 Docker 私有化部署。

[在线文档](https://kriswuli006.github.io/k-graph-saas/) · [十分钟离线示例](examples/evidence-walk/README.md) · [查看三题对照](examples/evidence-walk/results.md) · [Docker 快速启动](#快速启动) · [图谱与工作台截图](#能力展示) · [MCP 接入](packages/dsh-plugin/README.md)

[![License](https://img.shields.io/github/license/KrisWuli006/k-graph-saas.svg?logo=github)](LICENSE)
[![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat&logo=docker&logoColor=ffffff)](docker-compose.yml)
[![Python](https://img.shields.io/badge/Python-3.12%20%7C%203.13-3776AB?logo=python&logoColor=white)](backend/pyproject.toml)
[![Vue](https://img.shields.io/badge/Vue-3-42B883?logo=vuedotjs&logoColor=white)](frontend/package.json)

![k-graph-saas · 知识图谱，一步到位](docs/public/showcase/home.png)

<details>
<summary><strong>登录、新对话与图谱入口</strong></summary>

![k-graph-saas 登录页](docs/public/showcase/login.png)

选择提问模板后可以继续编辑，不会自动发出消息。按 <kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>K</kbd> 搜索对话与个人文件。

![新对话与提问模板](docs/public/showcase/start.png)

在可读取的本地知识库卡片上点击「查看图谱」打开关系图，点击右上角「全网研究」按研究问题自动新建专题知识库；卡片角标提示网页监控的未读变化数量。

![知识库目录与全网研究入口](docs/public/showcase/catalog.png)

</details>

## 它解决什么问题

如果「潮汐索引」停止更新，值班人员该通知哪家客户？在[虚构案例](examples/evidence-walk/results.md)中，没有一份文档写全了答案。沿着数据流向，可以逐条核对三份记录：

| 从哪里出发 | 下一步 | 依据 |
| --- | --- | --- |
| 潮汐索引 | 向河口同步供数 | [服务目录，第 4 行](examples/evidence-walk/sources/01-service.md?plain=1#L4) |
| 河口同步 | 向岸线看板供数 | [数据交接单，第 3 行](examples/evidence-walk/sources/02-handoff.md?plain=1#L3) |
| 岸线看板 | 交付给白鹭物流 | [客户交付单，第 3 行](examples/evidence-walk/sources/03-customers.md?plain=1#L3) |

**白鹭物流可能受影响，实际影响仍待确认。** 换成「北湾库存」，只有一份[参会记录](examples/evidence-walk/sources/04-incident.md?plain=1#L4)，没有客户交付关系，所以答案是「不知道」。

在仓库根目录用 Node.js 22+ 运行，无需 Docker、模型或 API Key：

```sh
node examples/evidence-walk/compare.mjs
```

示例对照的是 TF-IDF 文本检索与按显式关系查找的结果。默认只取 3 行文本；加上 `--top-k 9` 取回全部正文后，文本检索也能找全证据。这不是线上模型的性能评测。

**用自己的文档试一遍：** [创建 Milvus 知识库](docs/intro/knowledge-base.md)，完成文档索引，再[配置抽取模型并提交图谱构建任务](docs/advanced/knowledge-base-graph.md#构建知识图谱)。仅上传文件不会自动构图。

**查一条关系，核对它的出处。** [双层检索](docs/advanced/knowledge-base-graph.md#双层检索与历史截止时间)为每条实时本地关系附上一处文档来源。用 `evidence_top_k` 补充文档候选，或用 `as_of` 查询指定时刻之前保存的快照。也可在本机[并列查看业务证据与 GitNexus 代码调用关系](examples/code-evidence/README.md)。

## 核心能力

| 能力 | 说明 |
|---|---|
| **智能体工作台与沙盒** | 在对话中用 `@` 引用知识库、文件或 Skill，查看工具执行状态、审批写入，并在隔离工作区预览或下载产物 |
| **多租户隔离** | 用户 / 部门 / 共享范围三级权限，知识库、图谱、Skills、模型按租户隔离 |
| **文档接入与 RAG** | PDF、Word、PPT、Markdown、网页自动解析、分块与向量索引（Milvus），内置检索测试与 RAG 评估 |
| **图谱构建与证据链** | LLM 抽取实体与关系写入 Neo4j；支持 1–8 跳路径分析、逆向遍历、原文行号定位、Markdown 证据导出与可选 AI 讲解 |
| **图谱深度洞察与双层检索** | 融合社区发现与 PageRank 枢纽/跨社区桥梁（GraphRAG 范式）、带来源的 Local+Global RRF 双层图谱检索（LightRAG 范式）、按 `as_of` 隔离历史帧、跨历史帧事实冲突雷达（Graphiti 范式）与 0–100 图谱健康体检（Cognee 范式） |
| **全网研究与订阅监控** | 按问题自动建专题知识库、公开网页去重订阅、定时变化监测、未读变化提醒与无历史失败来源清理 |
| **时间轴与研究团队** | 不可变网页快照时间轴、逐行版本 Diff、团队共享研究记忆、三研究员加主编带版本引用报告（Markdown / HTML 导出） |
| **3D 图谱与情报大屏** | 3D 交互实体图谱、历史帧快照保存与增删对比，实时聚合专题变化与图谱拓扑 |
| **MCP Server** | 通过 [标准 MCP 服务](packages/dsh-plugin/README.md) 向兼容客户端提供 13 个图谱和研究工具，使用 stdio 通信 |
| **DeepSeek Harness 插件** | 提供 [`@k-graph-saas/dsh-plugin`](packages/dsh-plugin/README.md)，以 13 个 Host 工具 + BFF 代理 + Web/Desktop UI 面板将知识图谱、GraphRAG 洞察与情报大屏直接嵌入 [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) |
| **私有部署** | Docker Compose 一键启动，数据、模型、密钥全部留在自有环境 |

[查看 8 个模块的操作截图](#能力展示)

## 适用场景

- **企业知识中台**：把制度、SOP、工单沉淀成可追问的关系图谱
- **运维与故障定位**：系统 → 服务 → 负责人 → 告警的链路推理
- **售前与交付**：客户 → 项目 → 合同 → 交付物的关联检索
- **研究与情报**：论文、报告、人物与机构的关系挖掘

## 快速启动

> 已有实例升级：当前主分支需要 business v2 / knowledge v4。使用旧知识库时，先备份，再按[维护窗口升级步骤](docs/advanced/deployment.md#专题研究表升级)检查并迁移。启动不会自动修改旧库。

k-graph-saas 默认使用 Docker Compose 和 Container 沙盒启动。每段智能体执行使用独立临时容器，工作目录文件持久保留，无需额外准备 KVM 节点。

### 前置条件

安装 Git、[Docker Engine](https://docs.docker.com/get-docker/) 和 Docker Compose v2，准备一个可用的大模型 API。macOS/Windows 使用 Docker Desktop 的 Linux 容器模式，并允许项目目录共享。

当前主分支基于 Yuxi 0.8 架构演进，默认面向全新部署，旧数据库、索引和文件布局不提供自动升级；请使用独立数据目录试用，0.8 架构基线见[上游 0.8.0 基线说明](docs/develop-guides/releases/0.8.0.md)。

Container 适合本地试用和单租户可信代码，共享宿主内核。需要 VM 隔离或持久用户环境时，在[快速开始](docs/intro/quick-start.md)选择 Cube 并准备 Linux/KVM 执行节点。

### 1. 获取代码并初始化

```bash
git clone https://github.com/KrisWuli006/k-graph-saas.git
cd k-graph-saas
./scripts/init.sh
```

Windows 在 PowerShell 中运行 `.\scripts\init.ps1`。脚本提示填写 SiliconFlow API Key，生成独立的应用安全密钥、runner 认证密钥和实例标识，并准备基础镜像。其他模型供应商可在登录后配置。已有 `.env` 时保留原密钥；切换到 Container 需设置 `SANDBOX_BACKEND=container` 后重新运行初始化。

### 2. 启动服务

```bash
docker compose --profile container config --quiet
docker compose --profile container up --build -d
```

`container` profile 会构建沙盒镜像并启动 runner。默认禁止沙盒联网，适用范围与配置见[Container 沙盒](docs/advanced/container-sandbox.md)。

### 3. 验证部署

```bash
docker compose --profile container ps
curl --fail http://localhost:5050/api/system/ready
```

返回的 `status` 为 `ready` 后，打开 [http://localhost:5173](http://localhost:5173)，初始化超级管理员并登录。在智能体中执行创建 `hello.txt` 的任务，并在工作区核对文件内容；完整操作见[快速开始](docs/intro/quick-start.md)。API 文档位于 [http://localhost:5050/docs](http://localhost:5050/docs)。

## 文档导航

- [项目介绍](docs/intro/project-overview.md)：了解能力、概念和系统边界。
- [快速开始](docs/intro/quick-start.md)：选择沙盒并启动开发环境。
- [命令行工具](docs/intro/cli.md)：登录实例、对话、发送附件和查询知识库。
- [公开 Agent API 入门](docs/intro/agents-api-quickstart.md)：外部应用创建会话、提交消息和读取结果。
- [模型配置](docs/intro/model-config.md)：接入聊天、嵌入和重排模型。
- [知识库教程](docs/intro/knowledge-base.md)：创建知识库并验证检索。
- [智能体开发](docs/agents/agents-config.md)：配置 Agent、工具和扩展。
- [生产部署](docs/advanced/deployment.md)：部署、升级、备份和排障。
- [版本变更记录](docs/develop-guides/changelog.md)：查看已发布变更。

## 能力展示

以下截图使用演示账号 **kris** 和示例数据，展示从文档入库到报告交付的过程。

### 01 · 统一智能体工作台

用户可以在同一个对话界面里引用本地知识库、全网研究专题库、个人文件或扩展 Skill；实时查看任务执行状态，并在对话中获取回答或生成的文件产物。

- 支持使用 `@` 快速引入知识库、文件与特定 Skill。
- 展示任务拆解步骤、工具调用状态与上下文 Token 消耗。
- 支持预览和下载生成的文件产物。

![k-graph-saas · 统一智能体工作台](docs/public/showcase/workbench.png)

<details>
<summary><strong>展开详细截图：对话、执行状态与人工审批</strong></summary>

**长任务执行状态与过程追踪**

后台异步执行复杂任务时，界面会实时呈现智能体的思考链路、步骤计划、子任务状态与工具调用日志，不再让长任务变成黑盒等待。

![k-graph-saas · 对话执行状态与模型用量](docs/public/showcase/execution.png)

**人工审批与交付卡片**

默认审批模式要求确认命令执行和当前 Project 外的文件写入，Project 内写入自动放行；完全信任模式不要求审批。任务完成后，用户可以通过交付卡片预览或保存文件。

![k-graph-saas · 文件写入审批](docs/public/showcase/approval.png)

</details>

### 02 · 知识库与 RAG

将团队文档与全网研究采集的公开资料统一管理并解析为结构化知识库。详情页集成 **文件管理、检索测试、知识图谱、专题研究、评估** 五个工作台标签，研究入库后文件列表与统计自动同步。

- 集中管理文件、目录与创建人信息，实时查看解析进度、Chunk 切片与 Token 统计。
- 支持配置 Embedding 与 Rerank 算法，并在后台直接进行多路召回测试与调优。
- 内置 RAG 效果评估工具，通过实际问答集量化测试知识库检索与回答质量。

![k-graph-saas · 知识库文件与创建人](docs/public/showcase/knowledge.png)

<details>
<summary><strong>展开详细截图：入库、检索与评估</strong></summary>

**文档解析与切片管理**

支持 PDF、Word、PPT、Excel、Markdown 等多种常见文档格式。接入 MinerU、PaddleOCR 云服务与可选自托管 MinerU，保留轻量 RapidOCR，提取文本、图片和表格内容并切分为 Chunk，生成向量索引供检索使用。

![k-graph-saas · 文档分块与原文](docs/public/showcase/chunks.png)

**知识库类型与外部数据源**

除了开箱即用的本地向量知识库，系统还支持直接连接 Dify、Notion 等外部知识库服务，通过统一检索器供 Agent 调用。

![k-graph-saas · 知识库类型与外部数据源](docs/public/showcase/sources.png)

**检索测试与重排序（Rerank）**

提供直观的检索测试工作台。输入测试 Query 即可实时查看 Embedding 向量初筛得分、混合检索结果以及 Rerank 重排序后的分数变化，方便直观验证召回效果。

![k-graph-saas · 检索测试与重排](docs/public/showcase/retrieval.png)

**RAG 效果评估**

支持构建基准问答评估集并批量评测检索召回率；提供参考答案和评判模型时，还可评估答案准确性，帮助发现知识盲区与配置短板。

![k-graph-saas · 评估基准和评估记录](docs/public/showcase/evaluation.png)

通过向量构建和图增强构建生成评估问答集，并逐题检查结果。

![k-graph-saas · 向量构建问答集](docs/public/showcase/qa-generation.png)

![k-graph-saas · 图增强问答集](docs/public/showcase/qa-graph.png)

![k-graph-saas · 逐题评估结果](docs/public/showcase/results.png)

</details>

### 03 · 知识图谱与关系探索

在 **知识库 → 知识图谱 → 路径分析** 中，依次点击两个实体或搜索起点和终点。例如，从青禾牧场到滨江店，沿三条关系核对采购、装车和签收记录。

- 在当前已加载的子图里找最短路径，逐步播放并高亮关系。支持按文件筛选，逆向查找不会翻转原关系。
- 点击实体或关系查看证据，选择“定位原文”跳到对应文档和行号。
- 选择“导出证据”下载 Markdown 证据快照，无需模型。主动点击“AI 讲解路径”才会把关系及每步最多 1,200 字符的索引分块发给默认模型。讲解和导出均支持 1–8 跳。

![k-graph-saas · 路径分析与来源证据](docs/public/showcase/graph-path.png)

<details>
<summary><strong>展开详细截图：图谱构建、节点详情与实体关系</strong></summary>

**节点详情与多处来源**

![k-graph-saas · 从实体核对多份文档](docs/public/showcase/graph.png)

**逐步讲解与出处**

以下示例使用合成文档和本地模型回放。讲解与索引分块摘录分开展示，点击“定位原文”核对高亮段落。

![k-graph-saas · 讲解与分块摘录对照](docs/public/showcase/graph-narration.png)

![k-graph-saas · 打开来源文档并高亮](docs/public/showcase/graph-source.png)

**图谱构建与索引状态**

管理员对已索引的 Milvus 文档块提交构建任务后，系统执行实体识别与关系抽取并写入 Neo4j。图谱构建不随文档解析自动触发，用户可查看实体、关系与后台任务进度。

![k-graph-saas · 图谱构建与索引状态](docs/public/showcase/graph-build.png)

**实体关系全景**

示例以食品追溯为中心，展示供应商、进货查验、生产加工和销售去向之间的关系。

![k-graph-saas · 实体关系全景](docs/public/showcase/graph-overview.png)

</details>

### 04 · 专题研究、时间轴与情报大屏

从 **知识库 → 全网研究** 输入问题，自动新建专题并收集公开来源（创建前校验搜索/抓取供应商配置，避免空库）。已有 Milvus 库也可直接进入 **专题研究** 标签页。

- **网页订阅与变化监控**：设置每小时 / 6 小时 / 24 小时 / 每周检查频率，支持手动立即检查；无历史版本的失败或待采集来源可直接移除释放配额。
- **时间轴与版本对比**：按不可变快照回放历史版本，逐行对比网页差异，并在目录角标确认未读变化。
- **团队研究记忆与引用报告**：沉淀共享记忆后，由三名研究员独立研读并交主编汇总为带版本编号引用的 Markdown 或可打印 HTML 报告。
- **3D 图谱与情报大屏**：**知识图谱 → 3D** 支持 360° 旋转、缩放与实体定位；**专题研究 → 情报大屏** 实时展示近期变化，支持保存图谱历史帧快照并回放对比增删差异。图谱抽取需单独启动，详见[使用步骤与模型输入](docs/advanced/knowledge-base-graph.md#全网研究与情报大屏)。

**四个跨库入口。** 在「探索图谱」选择最多四个可读库，同名实体不自动合并；「深度研究」打开专题；「情报中心」从变化跳到版本和引用报告；「记忆中心」按库、文字及类别检索。在单库 2D 图可展开分组、对照两个快照，或把核验过的路径导出为离线交互报告并打印 PDF。订阅可明确选择 RSS / Atom 或 GitHub Releases，旧网页来源不改变读取方式。

![k-graph-saas · 大屏与实时变化](docs/public/showcase/research-screen.png)

<details>
<summary><strong>展开专题建库、时间轴、研究报告与 3D 图谱</strong></summary>

以下为虚构的冷链追溯示例；搜索、嵌入和对话模型采用本地回放，实际使用需要配置相应的供应商。

![并排探索两个知识库](docs/public/showcase/hub-explore.png)

![按类别筛选长期记忆](docs/public/showcase/hub-memories.png)

![对照 2D 历史图谱快照](docs/public/showcase/hub-history.png)

![三跳路径的离线证据故事](docs/public/showcase/hub-story.png)

![k-graph-saas · 从问题新建专题](docs/public/showcase/research-create.png)

![k-graph-saas · 来源追踪和向量入库状态](docs/public/showcase/research-imported.png)

![k-graph-saas · 时间轴和网页版本差异](docs/public/showcase/research-timeline.png)

![k-graph-saas · 团队研读与共享记忆](docs/public/showcase/research-team.png)

![k-graph-saas · 带版本引用的研究报告](docs/public/showcase/research-report.png)

![k-graph-saas · 从当前子图打开 3D 视图](docs/public/showcase/research-space.png)

</details>

### 05 · DeepSeek Harness 原生融合插件（`@k-graph-saas/dsh-plugin`）

通过 [`packages/dsh-plugin`](packages/dsh-plugin/README.md)，可以将 `k-graph-saas` 作为远程多租户知识图谱与专题研究后端，直接嵌入 [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) 的 Web / Electron 桌面外壳中运行：

- **Host 侧工具与安全代理**：向 `dsh` 注册 13 个原生 Agent 工具（知识库检索、Neo4j 子图、1–8 跳最短路径证据、GraphRAG 社区与健康度、LightRAG 双层融合检索、Graphiti 时序冲突雷达、专题研究、版本 Diff、引用报告与 3D 图谱帧），并在 `ctx.webServer` 挂载受鉴权白名单保护的 `/api/kgraph` BFF 代理；凭据仅留在 `$DSH_HOME/k-graph-saas.json`（权限 `0600`），浏览器不接触明文密钥。
- **Client 侧双视图 UI**：在 `dsh` 左侧导航提供全画布 **「知识图谱」** 主面板，并在对话右侧栏提供可停靠标签页，支持一键把路径证据或实体追问发送到新的 `dsh` 对话。

```bash
npx @deepseek-ai/dsh plugin --profile web add ./packages/dsh-plugin
npx @deepseek-ai/dsh web
```

![DeepSeek Harness 中的 k-graph-saas 路径分析与 AI 讲解](docs/public/showcase/dsh-plugin-path.png)

![DeepSeek Harness 中的 k-graph-saas 3D 历史帧对比与团队记忆大屏](docs/public/showcase/dsh-plugin-3d.png)

### 06 · 多智能体与扩展生态

一个 Agent 可以灵活组合模型、提示词、知识库、外部工具与专用子智能体。面对复杂任务，主智能体负责规划拆解，多个 SubAgents 分头异步并行执行，Skills 与 MCP 协议提供能力扩展。

- 自由配置 Agent 的基座模型、知识挂载、工具调用与系统提示词。
- 支持多个 SubAgents 异步并行执行深度调研、数据分析或内容生成。
- 原生兼容 Skills 插件机制与 MCP（Model Context Protocol）标准协议。

![k-graph-saas · 智能体管理](docs/public/showcase/agents.png)

<details>
<summary><strong>展开详细截图：Agent 配置、子智能体与扩展能力</strong></summary>

**Agent 配置与行为定制**

智能体提供丰富的模块化配置项，可以按需组合大模型、挂载的知识库、自定义 Tools、MCP 服务、前置提示词与子智能体，并支持灵活配置在部门或团队内的共享可见范围。

![k-graph-saas · 智能体配置](docs/public/showcase/agent-config.png)

**子智能体并行执行**

支持主智能体将复杂的多步骤任务拆解后，派出多个专属 SubAgent 异步并行跑任务（例如分头检索不同领域的法规、分别撰写报告不同章节），执行完毕后汇总结果。

![k-graph-saas · 多智能体协作](docs/public/showcase/delegation.png)

**Skills、MCP 与生态扩展**

统一接入并管理 Skills 扩展技能与 MCP Servers 外部协议，支持针对不同角色分配权限与使用范围；借助渐进式披露机制，在真正需要时按需动态解析并加载工具。Skill 在线安装支持 skills.sh 以及魔搭社区的 skill。

![k-graph-saas · 技能列表](docs/public/showcase/skills.png)

可以查看并在线编辑 skill

![k-graph-saas · 在线编辑技能文件](docs/public/showcase/skill-editor.png)

可以配置 skill 权限和依赖

![k-graph-saas · 技能权限和运行依赖](docs/public/showcase/skill-access.png)

内置工具列表

![k-graph-saas · 内置工具](docs/public/showcase/tools.png)

</details>

### 07 · 沙盒工作区与文件产物

智能体可以通过沙盒工具读写文件。智能体不仅能在对话中回答问题，还能把分析研究成果沉淀为 Markdown 文档、数据表格、HTML 页面或可执行代码，并在工作区中随时查看与下载。

- 通过沙盒限制工具可访问的文件范围。
- 支持生成图文报告、数据分析图表、Web 页面等多种格式产物。
- 在浏览器中预览受支持的文件格式，并打包下载。

![k-graph-saas · 个人空间与 HTML 报告](docs/public/showcase/workspace.png)

<details>
<summary><strong>展开详细截图：文件管理、在线预览与任务交付</strong></summary>

**工作区文件管理**

可视化管理任务在工作区中读取与产生的文件，清晰展示目录层级、文件类型与体积大小，方便在会话之间复用中间产物。

![k-graph-saas · 工作区文件管理](docs/public/showcase/files.png)

**HTML、PDF、图表与代码在线预览**

智能体生成的报告文档、可视化 HTML 网页、图片图表或代码脚本，无需下载即可直接在浏览器内置的预览器中渲染并进行交互查看。markdown 还支持在线编辑保存。

![k-graph-saas · Markdown 文件预览](docs/public/showcase/preview.png)

**对话中的文件交付**

任务执行完毕后，对话气泡中会生成结构化的交付卡片，直观呈现文件摘要、格式与操作按钮，支持直接打开预览或保存到本地。

![k-graph-saas · 对话中的文件交付](docs/public/showcase/delivery.png)

</details>

### 08 · 团队治理与运行管理

专为企业和团队多人协作打造。管理员可以集中管理成员与部门组织架构、统一配置模型接入凭据与 API Key，并通过监控看板查看平台的运行状况与调用指标。

- 支持按用户、部门和共享范围配置知识库、Agent 等资源的访问与管理权限。
- 集中配置和调度多供应商的大模型能力，统一管理 API Key 凭据。
- 实时统计分析使用量、请求趋势与资源负载，辅助运行维护。

![k-graph-saas · 知识库读写权限](docs/public/showcase/permissions.png)

<details>
<summary><strong>展开详细截图：权限、模型与运行数据</strong></summary>

**用户、部门与细粒度权限体系**

通过用户、部门和资源共享范围控制知识库、智能体等资源的访问与管理权限；沙盒工作区按用户隔离。

![k-graph-saas · 用户与部门管理](docs/public/showcase/members.png)

**模型供应商与统一凭据管理**

支持接入主流大模型供应商（OpenAI、Anthropic、DeepSeek、Qwen 及 OpenAI 兼容自建端点如 vLLM 等），集中维护 API Key 凭据并统一分配模型能力，密钥对普通成员完全脱敏。

![k-graph-saas · 模型供应商](docs/public/showcase/providers.png)

**Dashboard 与系统运行监控**

运维数据看板展示会话、模型和工具调用、Token 消耗以及 VM 状态等统计，为容量规划和成本核算提供数据支撑。

![k-graph-saas · 数据总览](docs/public/showcase/dashboard.png)

![k-graph-saas · 调用与资源统计](docs/public/showcase/usage.png)

</details>

## 参与贡献

欢迎提交 Issue、改进文档、修复 Bug 和贡献功能。开发流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，完整规范见 [文档参与指南](docs/develop-guides/contributing.md)。

感谢所有贡献者的支持！

<a href="https://github.com/KrisWuli006/k-graph-saas/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=KrisWuli006/k-graph-saas&max=100&columns=10" />
</a>

## 上游基线与功能差异

- **上游来源与许可证**：k-graph-saas 的首个提交 `31075bd` 基于 [xerrors/Yuxi](https://github.com/xerrors/Yuxi) 的提交 `2e8b436`（2026-11-06，MIT License）进行二次开发。两棵树同含 2,292 个文件，其中 2,260 个完全一致；原 [LICENSE](LICENSE) 文件及 `Copyright (c) 2025 Yuxi Project Contributors` 版权声明完整保留。本仓库未以 Git Fork 形式导入历史，也不改写已有提交历史，特此公开对应基线提交以便独立核对。
- **相对上游的新增与定制**：
  - **知识图谱证据与路径分析**（`5dc15d6`、`2cff509`）：可见子图最短路径分析、逐步高亮、来源文档原文定位、纯证据 Markdown 导出与可选 AI 讲解，以及导航与画布交互改进。
  - **专题研究工作台**（knowledge schema v3）：按问题创建个人范围专题库、公开网页去重与定时变化监测、版本时间轴与逐行差异对比、失败来源移除与配额管理、团队研究记忆、三研究员加主编带编号引用报告（Markdown/HTML 导出）、3D 实体关系图谱与历史帧对比。
  - **图谱深度洞察与双层检索**（`/api/graph/insights`、`/api/graph/dual-retrieve`、`/api/knowledge/research/{kb_id}/evolution`）：确定性标签传播社区划分、PageRank 枢纽与跨社区桥梁实体、0–100 图谱健康体检、Local+Global RRF 双层融合图谱检索，以及跨历史帧的事实变更/目标漂移冲突雷达。
  - **DeepSeek Harness 原生融合插件**（`packages/dsh-plugin`）：提供 `@k-graph-saas/dsh-plugin`（13 个 Host 工具 + `/api/kgraph` BFF 代理 + Web/Desktop 左侧主面板与右侧会话停靠面板），支持直接将 `k-graph-saas` 图谱、GraphRAG 洞察与情报大屏嵌入 DeepSeek Harness。
  - **包名与入口统一**（`b00e464`、`3f433c4`）：后端 Python 包迁至 `k_graph_saas`，CLI 与用户文档入口统一为 `k-graph-saas`。
- **兼容保留项**：为避免破坏既有部署配置、公开 API 与容器运行脚本，仓库保留了 `YUXI_*` 环境变量前缀、`yuxi.*` Public API 字段前缀及既有 Cube/Sandbox 模板命名；这些标识为刻意兼容保留。若需要跟随上游持续版本迭代，建议直接使用 [xerrors/Yuxi](https://github.com/xerrors/Yuxi)。
- **验证边界**：代码交付执行工程契约检查、后端单测与真实 PostgreSQL/HTTP 集成测试、前端单测/构建及文档构建；外部搜索、抓取与模型能力测试在隔离环境中采用受控回放，不等同于生产供应商在线验证。

---

## 许可证

k-graph-saas 本体采用 MIT License，详见 [LICENSE](LICENSE)。Docker Compose 引入的第三方组件遵循各自的许可证；再分发和商业部署前，请按实际镜像版本核对上游许可和源码义务，相关边界见[生产部署指南](docs/advanced/deployment.md)。

k-graph-saas 基于并参考了以下开源项目：

- [Yuxi](https://github.com/xerrors/Yuxi)：上游代码基线（提交 `2e8b436`，MIT License）；
- [LightRAG](https://github.com/HKUDS/LightRAG)：早期图谱构建和检索思路；
- [DeepAgents](https://github.com/langchain-ai/deepagents)：深度智能体框架；
- [DeerFlow](https://github.com/bytedance/deer-flow)：沙盒智能体架构思路；
- [RAGFlow](https://github.com/infiniflow/ragflow)：文档分块策略；
- [LangGraph](https://github.com/langchain-ai/langgraph)：智能体编排基础；
- [QwenPaw](https://github.com/agentscope-ai/QwenPaw)：模型配置和个人文件区域设计。
