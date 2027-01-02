# 知识图谱

本页说明 Milvus 知识库示例问题和图谱运维。它面向管理员和需要查看结果的用户；文档导入和 API 见[文档导入与查询 API](./knowledge-base-api.md)，状态和存储边界见[知识库机制](../mechanisms/knowledge-base.md)。

## 示例问题

知识库详情页可以根据文件列表生成 `sample_questions`，供检索测试选择。示例问题适合快速检查入口是否可用，但不等于经过人工审核的评估基准。需要可比较的检索分数时，请使用[知识库评估](../intro/evaluation.md)并检查参考 chunk 和答案。

## 构建知识图谱

知识图谱只支持 Milvus 知识库。开始前确认：

- 文档已经解析并完成向量索引；
- 已在图谱配置中选择 LLM 抽取模型；
- 当前账号有知识库管理权限；
- Neo4j 和 Milvus 服务可访问。

在知识库详情页配置抽取器并提交构建任务。任务会从已索引的 chunk 中抽取实体和关系，随后写入结构数据和向量索引。详情页可以查看抽取、结构写入、向量索引进度和失败 chunk。

三类存储分别拥有不同事实：

| 存储 | 负责的事实 |
| --- | --- |
| PostgreSQL | chunk、抽取状态、图谱处理状态和任务信息 |
| Neo4j | 实体、关系和 chunk 关联 |
| Milvus | 实体与三元组的语义向量索引 |

检索时，系统可以把图谱实体/关系结果与文本 chunk 结果融合。图谱页要求管理员及以上角色，并且拥有该知识库的读取权限；配置抽取器、开始构建、重置和修复索引要求管理权限。

## 查找路径和导出证据

1. 打开知识库的“知识图谱”页。点击一个实体，查看“来源证据”，或选“从这里出发”。
2. 在“路径分析”中点选另一个实体，也可以直接搜索起点和终点。若只需要一个文件，先使用“按文件查看”。
3. 点击步骤或“播放”切换高亮，选择“定位原文”查看文档。箭头表示原关系；关闭“允许逆向查找”可只走顺向关系。
4. 对不超过 8 跳且来源完整的路径，选“导出证据”下载 Markdown，或选“交互报告”下载一个 HTML 文件。断网后仍可逐步播放、展开证据、演示，用“打印 / 导出 PDF”保存全部步骤。两种导出都不调用模型；单独点击“AI 讲解路径”才使用默认模型。
5. 在 2D 工具栏打开“沉浸全屏”。点“聚合”按实体类型收拢图谱，点一个组只展开该组，点“展开全部”回到原图。选“时间轴”可以拖动到已有快照，另选较早基线查看新增实体、失效关系与变化候选；“返回实时图”才可重新寻路。

结果只覆盖当前子图。找不到路径时，请检查文件筛选、节点上限和关系方向。原文更新或授权失效时，不沿用旧讲解。参见[证据来源和模型输入范围](../mechanisms/knowledge-base.md#从图谱关系核对原文)。

## 全网研究与情报大屏

在“设置 → 网络搜索”中配置搜索和正文抓取供应商。确认嵌入模型、Milvus、MinIO、PostgreSQL、Redis 和 worker 可用。报告使用系统默认对话模型。未配置联网服务时，可浏览已有档案，但不可用虚构资料替代检索。

1. 在知识库目录选“全网研究”，填写专题名、研究问题与嵌入模型。可限定最近一天、一周、一月或一年以及最多八个域名。一次最多收集十二个来源。也可在既有 Milvus 库的“专题研究 → 来源”中发起搜索。
2. 来源卡片会显示采集时间与入库状态。在“网页订阅”中填公开地址，可选仅手动、每小时、每六小时、每天、每周。添加时检查一次；切回“仅手动”可停订。外部调用可能产生费用，不要提交带私密参数的链接。
3. 知识库目录和时间轴显示未读变化。点击变化按版本查看或比较同一来源；回放从已载入的最早记录开始，加载更早记录后可扩大范围。点击“全部标为已读”只影响自己。
4. “研究团队”中可保存、修订或删除库内共享记忆。选择 1–8 个来源和最多 6 条记忆，输入问题后生成报告。每次最多四次对话模型调用，每个来源最多发送 2,800 字符，记忆只作背景。点击引用查看生成时的快照；可导出 Markdown 或可打印 HTML。
5. “知识图谱 → 3D”显示当前实体子图。进入“专题研究 → 情报大屏”查看当前库的资料数、订阅、未读变化与实体关系，可拖动、缩放、暂停和定位实体。选择“保存快照”后可回放和比较历史拓扑。可见页面默认每 10 秒刷新，有活动任务时每 3 秒刷新。

图谱需要单独配置并运行抽取任务，网络采集和向量入库不会自动调用抽取模型。详见[专题研究与订阅](../mechanisms/knowledge-base.md#专题研究与订阅)与[存量实例升级](./deployment.md#专题研究表升级)。

### 从顶层入口跨库研究

| 入口 | 可以做什么 |
| --- | --- |
| 探索图谱 | 并排查看 1–4 个可读本地库。同名实体按库区分；点库名旁的 2D 链接进入单库图。 |
| 深度研究 | 按专题打开来源、团队与报告，也可从问题建库。平台筛选限定公开搜索站点，不是接入平台账号。 |
| 情报中心 | 在最近 40 条动态中筛选知识库、渠道或未读，跳转原版本。渠道描述出处，不代表内容已核实。 |
| 记忆中心 | 按内容、库名和类别查找记忆。管理者可编辑；已过期的记忆不能投入新团队报告。 |

在“专题研究 → 来源”选“RSS / Atom”并填写公开 Feed 地址，或选“GitHub Releases”填写仓库地址。管理员须预先将订阅域名加入 `YUXI_URL_WHITELIST`；普通网页仍走实例的抓取供应商。打开版本的影响清单，分别核对本版提及、相对于上一版的变化候选以及引用对应版本的报告。若旧版投影已撤下，界面不把缺少提及解读为实体消失。

## 失败和修复

图谱后台作业把可序列化 payload 保存在 PostgreSQL 的 `BackgroundJobRecord`（`background_jobs` 表），提交后交给 ARQ worker。`BackgroundJobRepository` 使用 attempt owner 与 lease 拒绝重复执行和迟到写入；worker 中断或租约过期时，作业收敛为 `failed`，保留错误供管理员检查外部副作用。任务失败或取消后：

1. 先保留任务错误和失败 chunk；
2. 检查 PostgreSQL 的 chunk 与处理状态；
3. 检查 Neo4j 的实体、关系和引用；
4. 检查 Milvus 的图向量索引；
5. 再决定重试、修复向量索引或重置图谱。

后台作业的 `success` 表示 worker 已完成编排，三类存储的一致性需分别回读。图谱状态接口把最近成功作业投影为 `build_job_status=completed`，失败或取消作业投影为 `failed`；同时检查抽取、结构和向量计数以及失败 chunk，不能只根据该概览判断所有 chunk 已成功。

## API 入口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/api/knowledge/knowledge-bases/{kb_id}/graph-build/status` | 查看图谱构建状态 |
| `POST` | `/api/knowledge/knowledge-bases/{kb_id}/graph-build/config` | 保存抽取配置 |
| `POST` | `/api/knowledge/knowledge-bases/{kb_id}/graph-build/index` | 提交图谱构建 |
| `POST` | `/api/knowledge/knowledge-bases/{kb_id}/graph-build/reset` | 重置图谱状态 |
| `POST` | `/api/knowledge/knowledge-bases/{kb_id}/graph-build/reconcile` | 修复图向量索引 |

Web 图谱接口以 `kb_id` 指定知识库：`GET /api/graph/evidence` 用返回的 `next_cursor` 作为下一页 `cursor` 获取出处，`POST /api/graph/path-report` 下载证据，`POST /api/graph/explain` 请求分步讲解。两项 POST 接收有序的 `steps`（每步含 `triple_id`、`chunk_id` 和可选的 `reverse`）以及可选的 `file_id`。接口字段和权限以部署实例的 Swagger 页面为准。

### 双层检索与历史截止时间

`POST /api/graph/dual-retrieve?kb_id=<id>` 返回 Local 实体关系、Global 社区主题、RRF 融合实体和关系出处。默认只读当前 PostgreSQL 图谱投影，不自动调用模型。

```json
{
  "query": "潮汐索引",
  "mode": "hybrid",
  "max_entities": 12,
  "max_communities": 5,
  "max_hops": 2,
  "evidence_top_k": 4
}
```

- 不传 `evidence_top_k` 或填 `0` 时，只查图谱。`1–20` 表示同时取回至多这么多条文档候选。文档检索沿用该库的向量、BM25 或混合模式；开启图增强时还尝试实体和关系向量检索、Neo4j 图扩散及排名融合。嵌入和重排可能调用配置的外部模型。检索失败不等同于无匹配。
- `evidence[]` 只返回仍属于当前文件和代次的候选，含排序分数与最多 600 字符的索引摘录。即使尚未构图，也可以有文档候选。候选分块不证明实体间存在关系。核对关系要看 `local_triples[].source`，它给出该关系的一处当前可见提及、文件名、分块 ID、代次、可用的行号和最多 1,200 字符的索引摘录。
- `limited=true` 表示候选图超过 500 个节点或 1,000 条内部关系的上限。结果另外受跳数和返回数量限制，不保证覆盖全库。查具体实体时用完整名称；看全图概况可单独查询“概览”。没有命中时不会用热门节点代替。
- 只查历史时，发送 `{"query":"潮汐索引","as_of":"2026-12-01T11:30:00+08:00"}`。需要带时区的 ISO 时间。返回 `snapshot` 中标明的、截止时刻之前（含当时）最近保存的一帧。早于首帧返回 404；与正数 `evidence_top_k` 同用返回 422。

历史快照只记录当时保存的图结构，不能证明关系何时生效或失效。历史结果不附当前关系出处或实时文档。需要旧版原文时，在专题研究时间轴单独核对保留的网页版本。

## 源码和测试

- [知识库路由](https://github.com/KrisWuli006/k-graph-saas/blob/main/backend/k_graph_saas/api/routers/knowledge/management.py)
- [图谱服务](https://github.com/KrisWuli006/k-graph-saas/blob/main/backend/k_graph_saas/modules/knowledge/graphs/service.py)
- [后台作业执行与故障收敛](https://github.com/KrisWuli006/k-graph-saas/blob/main/backend/k_graph_saas/workers/background_jobs.py)
- [知识库 unit tests](https://github.com/KrisWuli006/k-graph-saas/tree/main/backend/test/unit/knowledge)
- [图谱和知识库 integration](https://github.com/KrisWuli006/k-graph-saas/tree/main/backend/test/integration/api)
