# 图谱子图查询的 seed 保留、路径预算与深度契约

状态：implemented
类型：bug-fix
Owner：backend/k_graph_saas/modules/knowledge/graphs/service.py

## 问题

图谱子图查询存在结果完整性与契约不一致：非文件查询把扩展路径节点排在命中的 seed 前，按节点上限截断时会丢失显式匹配的 seed；通用与按文件查询都用 `UNWIND seeds` 后的全局路径 `LIMIT`，高分支 seed 可耗尽预算饿死其他 seed；种子子图查询未约束路径中间节点属于当前知识库，且不返回孤立 seed。API 与前端声明支持 1–5 跳，而服务层静默钳制为 3 跳。

双层图谱检索还存在 PageRank 映射只包含社区 top 实体与枢纽、global 模式混入本地 seed 重叠、节点上限截断后残留悬空三元组，以及中文分词跨分隔符拼接 bigram 与单字泛命中问题。时序演化在显式 baseline 早于最近 20 帧窗口时缺少顺序校验。

## 决策

### 实现方案

- **子图查询（`KnowledgeGraphService`）**：`_build_query` 与 `_query_file_nodes_sync` 在 seed 选取前按稳定字段与 `elementId` 排序，返回值统一为 `seeds + 扩展路径`；扩展改为每个 seed 独立子查询（`CALL (seed)`，Neo4j 5.26）并限制 `paths_per_seed`（通用/文件查询为 10，种子子图为 4），过滤孤立 seed 的 `null` 路径，保持总路径预算不高于原先全局上限。`_build_seed_subgraph_query` 约束路径上每个节点都带当前 `MilvusKB:<kb label>` 标签，并保留孤立 seed。
- **深度契约**：`GET /api/knowledge/graphs/{kb_id}/subgraph` 的 `max_depth` 收紧为 1–3，前端 `KnowledgeGraphSection` 的滑块同步上限为 3；服务层仍保留安全钳制，覆盖直接服务调用。
- **图谱智能（`graph_intelligence.py`）**：双层检索直接使用全量 `compute_pagerank`；`mode="global"` 时社区打分不含本地 seed 重叠；邻域扩展仅在边的两个端点都能被纳入节点上限时加入三元组；`_tokenize` 按连续 CJK 片段生成 bigram（不跨英文/标点拼接，长度 ≥2 的片段不产生单字 token）。`get_evolution` 拒绝 baseline 晚于 target（`InvalidInputError` → 422），并在文档中明确“baseline + 最近 20 帧”的时间轴语义。

## 替代方案

- 保留全局路径截断，仅把 seeds 排到返回结果最前：仍会让高分支 seed 饿死其他 seed，且不能保证子图覆盖，故不采用。
- 放开 depth 4–5 而不设置成本预算：Neo4j 变长路径枚举成本随跳数快速增长，当前没有图规模测量支撑，故优先让 API/前端与安全上限一致。
- 时序演化补齐窗口外所有中间帧：需要新增有界历史查询和响应字段，超出本次缺陷修复范围；先固定顺序校验与时间轴语义。

## 后果

- 通过 API 请求 `max_depth` 4 或 5 的调用方由“静默降为 3 后成功”变为收到 422；这是契约收紧而非运行时故障。
- 图查询对每个 seed 多一次按 seed 限额的子查询，Cypher 复杂度增加，但深度仍封顶 3 且单 seed 路径数有界。
- 中文图谱检索的种子命中去除了单字偶然匹配，依赖双字词的召回更精确；只有单字查询继续走精确子串匹配。

## 验证

- 单元测试：`backend/test/unit/graphs/test_milvus_graph_query.py` 断言 seed 排序、`seeds + reduce(...)` 返回顺序、`CALL (seed)`、`$paths_per_seed` 与种子子图中间节点约束；`backend/test/unit/knowledge/test_graph_intelligence.py` 覆盖分词边界、悬空三元组、演化 baseline 顺序校验及既有 RRF/时序用例。
- 集成测试（真实 Neo4j）：`backend/test/integration/graphs/test_subgraph_seed_budget.py` 覆盖 seed 保留、per-seed 公平预算、跨 KB 中间节点排除与孤立 seed 返回。
- 命令：`docker compose exec api uv run --no-sync --group test pytest test/unit/graphs/test_milvus_graph_query.py test/unit/knowledge/test_graph_intelligence.py -q`；`docker compose exec api uv run --no-sync --group test pytest test/integration/graphs/test_subgraph_seed_budget.py -q`。
- 执行环境说明：本机无 Docker 守护进程，容器内 pytest 与 Neo4j 集成测试未运行；图谱智能纯函数用例已在隔离依赖脚本下通过。
