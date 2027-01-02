"""图谱深度洞察、双层检索融合与时序演化分析服务。

融合社区发现与全局枢纽排序（GraphRAG 范式）、本地+全局 RRF 双层检索（LightRAG 范式）、
跨历史帧事实演化与冲突检测（Graphiti 范式）以及图谱健康度诊断（Cognee 范式）。
所有计算基于 PostgreSQL 当前可见实体/三元组投影与历史帧，零额外 Schema 变更。
"""

from __future__ import annotations

import asyncio
import re
from collections import Counter, defaultdict
from datetime import datetime
from typing import Any, Literal, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from k_graph_saas.infrastructure.postgres.manager import pg_manager
from k_graph_saas.modules.knowledge.repositories import research as research_repo
from k_graph_saas.modules.knowledge.repositories import research_frames as frames_repo
from k_graph_saas.modules.knowledge.repositories.graphs import KnowledgeGraphRepository
from k_graph_saas.shared.datetime import utc_isoformat, utc_now
from k_graph_saas.shared.errors import StateConflictError

DualMode = Literal["hybrid", "local", "global"]

_TOKEN_RE = re.compile(r"[\u4e00-\u9fff]+|[a-z0-9_]{2,}", re.IGNORECASE)
_ISO_WITH_TIMEZONE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$")


class DualRetrieveRequest(BaseModel):
    """本地实体邻域 + 全局社区主题的 RRF 双层图谱检索输入。"""

    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    query: str = Field(min_length=1, max_length=400)
    mode: DualMode = "hybrid"
    max_entities: int = Field(default=12, ge=1, le=50)
    max_communities: int = Field(default=5, ge=1, le=20)
    max_hops: int = Field(default=2, ge=1, le=3)
    evidence_top_k: int = Field(default=0, ge=0, le=20)
    as_of: AwareDatetime | None = None

    @field_validator("as_of", mode="before")
    @classmethod
    def parse_as_of(cls, value):
        """只接受带时区的 ISO 时间，不猜测数字时间戳的单位。"""
        if value is None:
            return None
        if not isinstance(value, str) or not _ISO_WITH_TIMEZONE_RE.fullmatch(value):
            raise ValueError("as_of 必须是带时区的 ISO 8601 时间")
        offset = value[-6:] if value[-1] != "Z" else "+00:00"
        if (offset != "+00:00" and int(offset[1:3]) > 23) or (offset != "+00:00" and int(offset[4:]) > 59):
            raise ValueError("as_of 时区偏移无效")
        return datetime.fromisoformat(value.replace("Z", "+00:00"))

    @model_validator(mode="after")
    def check_scope(self) -> Self:
        """历史快照和实时文档召回互斥。"""
        if self.as_of is not None and self.evidence_top_k:
            raise ValueError("历史快照不支持当前文档召回")
        if "\x00" in self.query:
            raise ValueError("检索问题含有无效字符")
        return self


def _normalize_graph(graph: dict[str, Any] | None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    raw_nodes = (graph or {}).get("nodes") or []
    raw_edges = (graph or {}).get("edges") or []
    nodes_by_id: dict[str, dict[str, Any]] = {}
    for item in raw_nodes:
        if not isinstance(item, dict):
            continue
        nid = str(item.get("id") or "").strip()
        if not nid:
            continue
        nodes_by_id[nid] = {
            "id": nid,
            "name": str(item.get("name") or nid),
            "type": str(item.get("type") or "Entity"),
        }

    edges: list[dict[str, Any]] = []
    seen_edges: set[tuple[str, str, str]] = set()
    for item in raw_edges:
        if not isinstance(item, dict):
            continue
        src = str(item.get("source_id") or item.get("source") or "").strip()
        dst = str(item.get("target_id") or item.get("target") or "").strip()
        rel = str(item.get("type") or item.get("label") or "RELATED_TO").strip() or "RELATED_TO"
        if not src or not dst or src not in nodes_by_id or dst not in nodes_by_id:
            continue
        key = (src, rel, dst)
        if key in seen_edges:
            continue
        seen_edges.add(key)
        edges.append(
            {
                "id": str(item.get("id") or f"{src}:{rel}:{dst}"),
                "source_id": src,
                "target_id": dst,
                "type": rel,
            }
        )
    return sorted(nodes_by_id.values(), key=lambda n: n["id"]), edges


def _tokenize(text: str) -> set[str]:
    """中文仅在连续字串内组双字词，不让单个常用字成为宽泛命中。"""
    tokens = set()
    for word in _TOKEN_RE.findall(text.lower()):
        if "\u4e00" <= word[0] <= "\u9fff":
            tokens.update(word[i : i + 2] for i in range(len(word) - 1))
        else:
            tokens.add(word)
    return tokens


def _match_score(query: str, query_tokens: set[str], text: str) -> float:
    candidate = text.lower().strip()
    if not candidate:
        return 0.0
    q = query.lower().strip()
    score = 0.0
    if q == candidate:
        score += 8.0
    elif q and q in candidate:
        score += 4.0
    elif candidate in q and len(candidate) >= 2:
        score += 3.0
    if query_tokens:
        cand_tokens = _tokenize(candidate)
        overlap = len(query_tokens & cand_tokens)
        if overlap:
            score += (overlap / len(query_tokens)) * 2.5 + min(overlap, 6) * 0.15
    return round(score, 4)


def compute_pagerank(
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
    *,
    iterations: int = 24,
    damping: float = 0.85,
) -> dict[str, float]:
    """确定性无向图 PageRank，用于识别图谱核心枢纽节点。"""
    n = len(nodes)
    if n == 0:
        return {}
    neighbors: dict[str, set[str]] = {node["id"]: set() for node in nodes}
    for edge in edges:
        s, t = edge["source_id"], edge["target_id"]
        if s != t and s in neighbors and t in neighbors:
            neighbors[s].add(t)
            neighbors[t].add(s)

    ranks = {node["id"]: 1.0 / n for node in nodes}
    base = (1.0 - damping) / n
    for _ in range(iterations):
        dangling_sum = sum(ranks[nid] for nid, nbrs in neighbors.items() if not nbrs)
        dangling_share = damping * dangling_sum / n
        next_ranks: dict[str, float] = {}
        for nid in ranks:
            inbound = sum(ranks[nbr] / len(neighbors[nbr]) for nbr in neighbors[nid])
            next_ranks[nid] = base + dangling_share + damping * inbound
        ranks = next_ranks
    return {nid: round(score, 6) for nid, score in ranks.items()}


def detect_communities(
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
    pagerank: dict[str, float],
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """确定性标签传播（Label Propagation）社区划分，按规模与中心度稳定编号。"""
    if not nodes:
        return [], {}

    adj: dict[str, Counter[str]] = {node["id"]: Counter() for node in nodes}
    for edge in edges:
        s, t = edge["source_id"], edge["target_id"]
        if s != t and s in adj and t in adj:
            adj[s][t] += 1
            adj[t][s] += 1

    # Deterministic asynchronous label propagation sorted by PageRank desc, id asc
    ordered_ids = sorted(adj.keys(), key=lambda nid: (-pagerank.get(nid, 0.0), nid))
    labels = {nid: nid for nid in ordered_ids}

    for _ in range(20):
        changed = False
        for nid in ordered_ids:
            nbrs = adj[nid]
            if not nbrs:
                continue
            weights: dict[str, float] = defaultdict(float)
            for nbr, count in nbrs.items():
                weights[labels[nbr]] += float(count) + pagerank.get(nbr, 0.0) * 0.1
            best_label = min(weights.items(), key=lambda kv: (-kv[1], kv[0]))[0]
            if best_label != labels[nid]:
                labels[nid] = best_label
                changed = True
        if not changed:
            break

    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    node_map = {n["id"]: n for n in nodes}
    for nid, label in labels.items():
        groups[label].append(node_map[nid])

    raw_clusters = sorted(
        groups.values(),
        key=lambda members: (-len(members), -sum(pagerank.get(m["id"], 0.0) for m in members), min(m["id"] for m in members)),
    )

    node_to_community: dict[str, int] = {}
    for comm_idx, members in enumerate(raw_clusters, start=1):
        for member in members:
            node_to_community[member["id"]] = comm_idx

    # 一次分配所有边，避免每个社区都扫描两遍整张图。
    internal: dict[int, list[dict]] = defaultdict(list)
    boundary: Counter[int] = Counter()
    for edge in edges:
        source = node_to_community[edge["source_id"]]
        target = node_to_community[edge["target_id"]]
        if source == target:
            internal[source].append(edge)
        else:
            boundary[source] += 1
            boundary[target] += 1

    communities: list[dict[str, Any]] = []
    for comm_idx, members in enumerate(raw_clusters, start=1):
        internal_edges = internal[comm_idx]
        sorted_members = sorted(members, key=lambda m: (-pagerank.get(m["id"], 0.0), m["name"], m["id"]))
        type_counts = Counter(m["type"] for m in members)
        rel_counts = Counter(e["type"] for e in internal_edges)
        top_entities = [
            {
                "id": m["id"],
                "name": m["name"],
                "type": m["type"],
                "pagerank": pagerank.get(m["id"], 0.0),
                "degree": sum(adj[m["id"]].values()),
            }
            for m in sorted_members[:6]
        ]
        anchor = sorted_members[0]["name"]
        dominant_types = [t for t, _ in type_counts.most_common(3)]
        top_rels = [r for r, _ in rel_counts.most_common(3)]
        cohesion = round(
            len(internal_edges) / max(1, len(internal_edges) + boundary[comm_idx]),
            3,
        )
        rel_clause = f"，核心关系：{' / '.join(top_rels)}" if top_rels else ""
        summary = (
            f"以「{anchor}」为核心的 {len(members)} 实体社区"
            f"（主要类型：{' / '.join(dominant_types)}，内部关系 {len(internal_edges)} 条{rel_clause}）。"
        )
        communities.append(
            {
                "id": comm_idx,
                "label": f"{anchor} 社区",
                "size": len(members),
                "internal_edges": len(internal_edges),
                "boundary_edges": boundary[comm_idx],
                "cohesion": cohesion,
                "dominant_types": dominant_types,
                "top_relations": top_rels,
                "top_entities": top_entities,
                "entity_ids": [m["id"] for m in sorted_members],
                "summary": summary,
            }
        )

    return communities, node_to_community


def compute_graph_insights(graph: dict[str, Any]) -> dict[str, Any]:
    """纯函数计算图谱社区、枢纽、跨社区桥梁与健康度诊断。"""
    nodes, edges = _normalize_graph(graph)
    node_count = len(nodes)
    edge_count = len(edges)

    if node_count == 0:
        return {
            "summary": {
                "node_count": 0,
                "edge_count": 0,
                "community_count": 0,
                "connected_components": 0,
                "density": 0.0,
                "avg_degree": 0.0,
                "limited": bool((graph or {}).get("limited")),
            },
            "health": {
                "score": 0,
                "orphan_count": 0,
                "orphan_ratio": 0.0,
                "orphans": [],
                "recommendations": ["当前知识库尚无已索引的图谱实体，请先提交图谱构建任务。"],
            },
            "communities": [],
            "top_hubs": [],
            "bridge_entities": [],
            "type_distribution": [],
            "relation_distribution": [],
            "generated_at": utc_isoformat(utc_now()),
        }

    adj: dict[str, set[str]] = {n["id"]: set() for n in nodes}
    degree_count: Counter[str] = Counter()
    for edge in edges:
        s, t = edge["source_id"], edge["target_id"]
        if s != t:
            adj[s].add(t)
            adj[t].add(s)
        degree_count[s] += 1
        degree_count[t] += 1

    # Connected components
    visited: set[str] = set()
    comp_sizes: list[int] = []
    for nid in adj:
        if nid in visited:
            continue
        stack = [nid]
        visited.add(nid)
        size = 0
        while stack:
            curr = stack.pop()
            size += 1
            for nbr in adj[curr]:
                if nbr not in visited:
                    visited.add(nbr)
                    stack.append(nbr)
        comp_sizes.append(size)

    pagerank = compute_pagerank(nodes, edges)
    communities, node_to_comm = detect_communities(nodes, edges, pagerank)

    top_hubs = [
        {
            "id": n["id"],
            "name": n["name"],
            "type": n["type"],
            "degree": degree_count[n["id"]],
            "pagerank": pagerank[n["id"]],
            "community_id": node_to_comm.get(n["id"]),
        }
        for n in sorted(nodes, key=lambda item: (-pagerank[item["id"]], -degree_count[item["id"]], item["id"]))[:12]
    ]

    # Cross-community bridge entities: nodes touching >=2 distinct communities
    bridge_entities: list[dict[str, Any]] = []
    for n in nodes:
        own_comm = node_to_comm.get(n["id"])
        touched = {node_to_comm[nbr] for nbr in adj[n["id"]] if nbr in node_to_comm}
        if own_comm is not None:
            touched.add(own_comm)
        if len(touched) >= 2:
            bridge_entities.append(
                {
                    "id": n["id"],
                    "name": n["name"],
                    "type": n["type"],
                    "community_id": own_comm,
                    "connected_communities": sorted(touched),
                    "bridge_span": len(touched),
                    "degree": degree_count[n["id"]],
                    "pagerank": pagerank[n["id"]],
                }
            )
    bridge_entities.sort(key=lambda b: (-b["bridge_span"], -b["pagerank"], b["id"]))

    orphans = [{"id": n["id"], "name": n["name"], "type": n["type"]} for n in nodes if degree_count[n["id"]] == 0]
    orphan_ratio = round(len(orphans) / node_count, 3)
    largest_comp_ratio = max(comp_sizes) / node_count if comp_sizes else 0.0
    undirected_pairs = {tuple(sorted((e["source_id"], e["target_id"]))) for e in edges if e["source_id"] != e["target_id"]}
    avg_degree = round((2.0 * len(undirected_pairs)) / node_count, 2)
    density = round(min(1.0, (2.0 * len(undirected_pairs)) / (node_count * (node_count - 1))), 4) if node_count > 1 else 0.0

    # Cognee-inspired graph hygiene score (0-100)
    connectivity_pts = min(40.0, largest_comp_ratio * 40.0)
    non_orphan_pts = (1.0 - orphan_ratio) * 30.0
    richness_pts = min(20.0, (avg_degree / 3.0) * 20.0)
    community_pts = 10.0 if len(communities) >= 2 and bridge_entities else (6.0 if edge_count > 0 else 0.0)
    health_score = int(round(max(0.0, min(100.0, connectivity_pts + non_orphan_pts + richness_pts + community_pts))))

    recommendations: list[str] = []
    if orphan_ratio > 0.2:
        recommendations.append(
            f"发现 {len(orphans)} 个孤立实体（占比 {round(orphan_ratio * 100)}%），建议补充上下文文档或放宽关系抽取提示词。"
        )
    if len(comp_sizes) > max(3, node_count // 4):
        recommendations.append(f"图谱分裂为 {len(comp_sizes)} 个孤立连通分量，建议补充跨实体关联材料以增强多跳推理路径。")
    if avg_degree < 1.5 and node_count >= 5:
        recommendations.append(f"平均实体度偏低（{avg_degree}），适合针对核心枢纽实体补充全网研究来源。")
    if not recommendations:
        recommendations.append("图谱连通性与社区结构健康，适合直接用于多跳路径分析与双层 GraphRAG 检索。")

    type_dist = [{"type": t, "count": c} for t, c in Counter(n["type"] for n in nodes).most_common(12)]
    rel_dist = [{"relation": r, "count": c} for r, c in Counter(e["type"] for e in edges).most_common(12)]

    return {
        "summary": {
            "node_count": node_count,
            "edge_count": edge_count,
            "community_count": len(communities),
            "connected_components": len(comp_sizes),
            "density": density,
            "avg_degree": avg_degree,
            "limited": bool((graph or {}).get("limited")),
        },
        "health": {
            "score": health_score,
            "orphan_count": len(orphans),
            "orphan_ratio": orphan_ratio,
            "orphans": orphans[:20],
            "recommendations": recommendations,
        },
        "communities": communities[:24],
        "top_hubs": top_hubs,
        "bridge_entities": bridge_entities[:12],
        "type_distribution": type_dist,
        "relation_distribution": rel_dist,
        "generated_at": utc_isoformat(utc_now()),
    }


def compute_dual_retrieve(graph: dict[str, Any], request: DualRetrieveRequest) -> dict[str, Any]:
    """LightRAG 风格双层检索（Local 实体邻域 + Global 社区主题 + RRF 融合）。"""
    nodes, edges = _normalize_graph(graph)
    limited = bool(graph.get("limited"))
    warning = "图谱已截断，以下结果只覆盖部分实体和关系。" if limited else ""
    node_map = {n["id"]: n for n in nodes}
    q_tokens = _tokenize(request.query)
    overview = request.query.lower() in {"概览", "总结", "全景", "图谱概览", "overview", "summary"}
    exact = {n["id"] for n in nodes if n["name"].lower() == request.query.lower()}
    seed_scores = {nid: 8.0 for nid in exact}
    if not exact:
        for node in nodes:
            score = max(_match_score(request.query, q_tokens, node[field]) for field in ("name", "type"))
            if score:
                seed_scores[node["id"]] = score
    # 关系本身命中才将两端都作为起点；只命中实体时，不能额外多走一跳。
    relation_scores = {label: _match_score(request.query, q_tokens, label) for label in {edge["type"] for edge in edges}}
    for edge in edges:
        if score := relation_scores[edge["type"]]:
            for endpoint in (edge["source_id"], edge["target_id"]):
                seed_scores[endpoint] = max(seed_scores.get(endpoint, 0.0), score * 0.85)
    for nid, rank in graph.get("seed_ranks", {}).items():
        seed_scores[nid] = seed_scores.get(nid, 0.0) + 4.0 / rank

    if not nodes or (not seed_scores and not overview):
        message = "图谱未命中，请核对关键词或查看文档候选。" if nodes else "当前知识库暂无可检索的实体图谱。"
        return {
            "query": request.query,
            "mode": request.mode,
            "limited": limited,
            "local_entities": [],
            "local_triples": [],
            "global_communities": [],
            "fused_entities": [],
            "fused_context_markdown": f"## 图谱检索结果：{request.query}\n\n{warning}{message}",
        }
    pagerank = compute_pagerank(nodes, edges)
    if overview and not seed_scores:
        seed_scores = {nid: 0.5 for nid in node_map}
    for nid in seed_scores:
        seed_scores[nid] = round(seed_scores[nid] + pagerank[nid] * 2.0, 4)

    local_ranked_ids = [nid for nid, _ in sorted(seed_scores.items(), key=lambda kv: (-kv[1], kv[0]))[: request.max_entities]]
    local_set = set(local_ranked_ids)

    # Expand 1..max_hops neighborhood around seed entities
    adj: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in edges:
        adj[e["source_id"]].append(e)
        adj[e["target_id"]].append(e)

    frontier = local_ranked_ids
    visited_nodes = set(local_set)
    local_edge_map: dict[str, dict[str, Any]] = {}
    for _ in range(request.max_hops if request.mode != "global" else 0):
        next_frontier: set[str] = set()
        for nid in frontier:
            for e in adj.get(nid, []):
                local_edge_map[e["id"]] = e
                for ep in (e["source_id"], e["target_id"]):
                    if ep not in visited_nodes and len(visited_nodes) < request.max_entities * 3:
                        visited_nodes.add(ep)
                        next_frontier.add(ep)
        frontier = sorted(next_frontier)
        if not frontier:
            break

    local_entities = [
        {
            "id": nid,
            "name": node_map[nid]["name"],
            "type": node_map[nid]["type"],
            "score": seed_scores.get(nid, 0.0),
            "pagerank": pagerank.get(nid, 0.0),
        }
        for nid in local_ranked_ids
    ]
    local_triples = [
        {
            "id": e["id"],
            "source_id": e["source_id"],
            "source_name": node_map[e["source_id"]]["name"],
            "relation": e["type"],
            "target_id": e["target_id"],
            "target_name": node_map[e["target_id"]]["name"],
        }
        for e in sorted(
            local_edge_map.values(),
            key=lambda item: (
                -(seed_scores.get(item["source_id"], 0.0) + seed_scores.get(item["target_id"], 0.0)),
                item["id"],
            ),
        )[: request.max_entities * 2]
    ]

    # 2. Global layer: rank communities by lexical + member overlap + cohesion
    scored_comms: list[tuple[float, dict[str, Any]]] = []
    communities = []
    if request.mode != "local":
        communities, _ = detect_communities(nodes, edges, pagerank)
    for comm in communities:
        members = set(comm["entity_ids"])
        seed_overlap = len(members & local_set)
        if not overview and not seed_overlap:
            continue
        # 先展示本社区中直接命中的实体，再用中心实体补足；概览仍按 PageRank 排序。
        if not overview:
            matched = [nid for nid in local_ranked_ids if nid in members][:4]
            representatives = [{**node_map[nid], "pagerank": pagerank[nid], "degree": len(adj[nid])} for nid in matched]
            representatives.extend(ent for ent in comm["top_entities"] if ent["id"] not in matched)
            comm["top_entities"] = representatives[:4]
        member_names = " ".join(e["name"] for e in comm["top_entities"])
        text = f"{comm['label']} {comm['summary']} {member_names}"
        lex_score = _match_score(request.query, q_tokens, text)
        total = round(lex_score + seed_overlap * 1.2 + comm["cohesion"] * 0.5 + min(comm["size"], 20) * 0.05, 4)
        scored_comms.append((total, comm))
    scored_comms.sort(key=lambda item: (-item[0], item[1]["id"]))
    global_communities = [
        {
            "id": comm["id"],
            "label": comm["label"],
            "size": comm["size"],
            "cohesion": comm["cohesion"],
            "score": score,
            "summary": comm["summary"],
            "top_entities": comm["top_entities"][:4],
        }
        for score, comm in scored_comms[: request.max_communities]
    ]

    # 3. Reciprocal Rank Fusion (RRF, k=60) across Local & Global rankings
    rrf_k = 60.0
    rrf_scores: dict[str, float] = defaultdict(float)
    sources_tag: dict[str, set[str]] = defaultdict(set)

    if request.mode in ("local", "hybrid"):
        for rank, ent in enumerate(local_entities, start=1):
            rrf_scores[ent["id"]] += 1.0 / (rrf_k + rank)
            sources_tag[ent["id"]].add("local")

    if request.mode in ("global", "hybrid"):
        global_rank = 0
        seen_global: set[str] = set()
        for comm in global_communities:
            for ent in comm["top_entities"]:
                if ent["id"] in seen_global:
                    continue
                seen_global.add(ent["id"])
                global_rank += 1
                rrf_scores[ent["id"]] += 1.0 / (rrf_k + global_rank)
                sources_tag[ent["id"]].add("global")

    fused_entities = [
        {
            "id": nid,
            "name": node_map[nid]["name"],
            "type": node_map[nid]["type"],
            "rrf_score": round(score, 6),
            "channels": sorted(sources_tag[nid]),
        }
        for nid, score in sorted(rrf_scores.items(), key=lambda kv: (-kv[1], kv[0]))[: request.max_entities]
    ]

    # Render concise dual-level Markdown context ready for LLM / dsh chat injection
    md_lines = [f"## 双层图谱检索上下文（模式：{request.mode}）", f"**查询**：{request.query}", ""]
    if warning:
        md_lines.extend([warning, ""])
    if request.mode in ("global", "hybrid") and global_communities:
        md_lines.append("### 全局社区主题（Global Layer）")
        for comm in global_communities:
            md_lines.append(f"- **{comm['label']}**（{comm['size']} 实体）：{comm['summary']}")
        md_lines.append("")
    if request.mode in ("local", "hybrid") and local_triples:
        md_lines.append("### 本地实体事实关系（Local Layer）")
        for triple in local_triples[:16]:
            md_lines.append(f"- `{triple['source_name']}` —[{triple['relation']}]→ `{triple['target_name']}`")
        md_lines.append("")
    if request.mode != "global" and not local_triples and local_entities:
        md_lines.append("命中实体（未找到邻接关系）：" + "、".join(n["name"] for n in local_entities))

    return {
        "query": request.query,
        "mode": request.mode,
        "limited": limited,
        "local_entities": local_entities if request.mode != "global" else [],
        "local_triples": local_triples if request.mode != "global" else [],
        "global_communities": global_communities if request.mode != "local" else [],
        "fused_entities": fused_entities,
        "fused_context_markdown": "\n".join(md_lines).strip(),
    }


def compute_temporal_evolution(
    current_graph: dict[str, Any],
    frames: list[dict[str, Any]],
    *,
    baseline_frame_id: int | None = None,
) -> dict[str, Any]:
    """Graphiti 风格时序图谱演化与事实冲突/漂移检测。"""
    curr_nodes, curr_edges = _normalize_graph(current_graph)
    curr_node_map = {n["id"]: n for n in curr_nodes}

    timeline = []
    for fr in frames:
        f_nodes, f_edges = _normalize_graph(fr.get("graph"))
        n_cnt, e_cnt = len(f_nodes), len(f_edges)
        f_pairs = {tuple(sorted((e["source_id"], e["target_id"]))) for e in f_edges if e["source_id"] != e["target_id"]}
        density = round(min(1.0, (2.0 * len(f_pairs)) / (n_cnt * (n_cnt - 1))), 4) if n_cnt > 1 else 0.0
        timeline.append(
            {
                "frame_id": fr["id"],
                "title": fr["title"],
                "captured_at": utc_isoformat(fr["captured_at"]) if hasattr(fr.get("captured_at"), "isoformat") else fr.get("captured_at"),
                "node_count": n_cnt,
                "edge_count": e_cnt,
                "density": density,
            }
        )

    baseline = None
    if baseline_frame_id is not None:
        baseline = next((fr for fr in frames if fr["id"] == baseline_frame_id), None)
    elif frames:
        baseline = frames[-1]

    base_nodes, base_edges = _normalize_graph(baseline.get("graph") if baseline else None)
    base_node_map = {n["id"]: n for n in base_nodes}

    curr_node_ids = set(curr_node_map)
    base_node_ids = set(base_node_map)

    emerged_entities = [curr_node_map[nid] for nid in sorted(curr_node_ids - base_node_ids)]
    retired_entities = [base_node_map[nid] for nid in sorted(base_node_ids - curr_node_ids)]

    def _edge_sig(edge: dict[str, Any]) -> tuple[str, str, str]:
        return (edge["source_id"], edge["type"], edge["target_id"])

    curr_edge_map = {_edge_sig(e): e for e in curr_edges}
    base_edge_map = {_edge_sig(e): e for e in base_edges}

    def _fmt_edge(e: dict[str, Any], nmap: dict[str, dict[str, Any]]) -> dict[str, Any]:
        return {
            "id": e["id"],
            "source_id": e["source_id"],
            "source_name": nmap.get(e["source_id"], {}).get("name", e["source_id"]),
            "relation": e["type"],
            "target_id": e["target_id"],
            "target_name": nmap.get(e["target_id"], {}).get("name", e["target_id"]),
        }

    new_relations = [_fmt_edge(curr_edge_map[k], curr_node_map) for k in sorted(set(curr_edge_map) - set(base_edge_map))]
    invalidated_relations = [_fmt_edge(base_edge_map[k], base_node_map) for k in sorted(set(base_edge_map) - set(curr_edge_map))]

    # Fact Conflict / Belief Revision Radar:
    # 1. Relation mutation: same (source, target) pair changed relation type between baseline and current
    # 2. Target drift: same (source, relation) replaced an invalidated target with a new target
    fact_conflicts: list[dict[str, Any]] = []
    seen_conflict_keys: set[tuple[str, str, str]] = set()

    base_by_pair: dict[tuple[str, str], set[str]] = defaultdict(set)
    curr_by_pair: dict[tuple[str, str], set[str]] = defaultdict(set)
    for s, rel, t in base_edge_map:
        base_by_pair[(s, t)].add(rel)
    for s, rel, t in curr_edge_map:
        curr_by_pair[(s, t)].add(rel)

    for pair in sorted(set(base_by_pair) & set(curr_by_pair)):
        old_only = sorted(base_by_pair[pair] - curr_by_pair[pair])
        new_only = sorted(curr_by_pair[pair] - base_by_pair[pair])
        if old_only and new_only:
            s, t = pair
            ckey = ("relation_mutation", s, t)
            if ckey not in seen_conflict_keys:
                seen_conflict_keys.add(ckey)
                s_name = curr_node_map.get(s, base_node_map.get(s, {})).get("name", s)
                t_name = curr_node_map.get(t, base_node_map.get(t, {})).get("name", t)
                fact_conflicts.append(
                    {
                        "kind": "relation_mutation",
                        "severity": "high",
                        "source_id": s,
                        "source_name": s_name,
                        "target_id": t,
                        "target_name": t_name,
                        "previous_relations": old_only,
                        "current_relations": new_only,
                        "description": f"实体对「{s_name} → {t_name}」的关系由 {', '.join(old_only)} 变更为 {', '.join(new_only)}。",
                    }
                )

    base_by_sr: dict[tuple[str, str], set[str]] = defaultdict(set)
    curr_by_sr: dict[tuple[str, str], set[str]] = defaultdict(set)
    for s, rel, t in base_edge_map:
        base_by_sr[(s, rel)].add(t)
    for s, rel, t in curr_edge_map:
        curr_by_sr[(s, rel)].add(t)

    for sr in sorted(set(base_by_sr) & set(curr_by_sr)):
        old_targets = sorted(base_by_sr[sr] - curr_by_sr[sr])
        new_targets = sorted(curr_by_sr[sr] - base_by_sr[sr])
        if old_targets and new_targets:
            s, rel = sr
            ckey = ("target_drift", s, rel)
            if ckey not in seen_conflict_keys:
                seen_conflict_keys.add(ckey)
                s_name = curr_node_map.get(s, base_node_map.get(s, {})).get("name", s)
                old_names = [base_node_map.get(x, {}).get("name", x) for x in old_targets]
                new_names = [curr_node_map.get(x, {}).get("name", x) for x in new_targets]
                fact_conflicts.append(
                    {
                        "kind": "target_drift",
                        "severity": "medium",
                        "source_id": s,
                        "source_name": s_name,
                        "relation": rel,
                        "previous_targets": old_names,
                        "current_targets": new_names,
                        "description": f"「{s_name}」的 [{rel}] 指向从 {', '.join(old_names)} 变更为 {', '.join(new_names)}。",
                    }
                )

    def _iso(ts: Any) -> Any:
        return utc_isoformat(ts) if hasattr(ts, "isoformat") else ts

    return {
        "baseline_frame": (
            {
                "id": baseline["id"],
                "title": baseline["title"],
                "captured_at": _iso(baseline.get("captured_at")),
            }
            if baseline
            else None
        ),
        "current_counts": {"nodes": len(curr_nodes), "edges": len(curr_edges)},
        "baseline_counts": {"nodes": len(base_nodes), "edges": len(base_edges)},
        "emerged_entities": emerged_entities[:50],
        "retired_entities": retired_entities[:50],
        "new_relations": new_relations[:60],
        "invalidated_relations": invalidated_relations[:60],
        "fact_conflicts": fact_conflicts[:30],
        "timeline": timeline,
    }


async def get_insights(kb_id: str) -> dict[str, Any]:
    """读取知识库当前可见图谱投影并输出社区、枢纽、桥梁与健康度诊断。"""
    async with pg_manager.get_async_session_context() as session:
        graph = await frames_repo.projection(session, kb_id)
    return await asyncio.to_thread(compute_graph_insights, graph)


async def dual_retrieve(kb_id: str, request: DualRetrieveRequest, *, uid: str | None = None) -> dict[str, Any]:
    """按历史帧或当前可见图谱查询，显式启用文档召回时复用问答检索器。"""
    if request.as_of is not None:
        async with pg_manager.get_async_session_context() as session:
            if not uid:
                raise StateConflictError("历史查询缺少当前用户身份")
            await research_repo.access(session, kb_id, uid)
            snapshot = await frames_repo.at_time(session, kb_id, request.as_of)
        result = await asyncio.to_thread(compute_dual_retrieve, snapshot.pop("graph"), request)
        stamp = utc_isoformat(snapshot["captured_at"])
        result["fused_context_markdown"] = (
            f"> 历史快照 #{snapshot['id']} · {stamp}，不代表当前事实。\n\n" + result["fused_context_markdown"]
        )
        return {**result, "snapshot": snapshot, "evidence": []}

    hits = []
    if request.evidence_top_k:
        from k_graph_saas.modules.knowledge.runtime import knowledge_base

        hits = await knowledge_base.aquery(request.query, kb_id, final_top_k=request.evidence_top_k)

    async with pg_manager.get_async_session_context() as session:
        # 文档、图和关系出处共用同一读快照；模型等待不占用此连接。
        await session.connection(execution_options={"isolation_level": "REPEATABLE READ"})
        evidence = await _document_evidence(session, kb_id, hits) if hits else []
        chunk_ids = tuple(item["chunk_id"] for item in evidence)
        graph = await frames_repo.projection(session, kb_id, query=request.query, chunk_ids=chunk_ids)
        result = await asyncio.to_thread(compute_dual_retrieve, graph, request)
        local = result["local_triples"]
        sources = await KnowledgeGraphRepository.retrieval_sources(session, kb_id, [t["id"] for t in local])

    citations = []
    for index, triple in enumerate(local, 1):
        source = sources.get(triple["id"])
        if not source:
            raise StateConflictError("关系来源不完整，请刷新图谱")
        triple["source"] = source
        if index <= 16:
            citations.append(f"- 第 {index} 条：{source['filename']} · 代次 {source['generation']} · 分块 {source['chunk_id']}")
    if citations:
        result["fused_context_markdown"] += "\n\n### 关系出处（按上文顺序）\n" + "\n".join(citations)
    return {**result, "snapshot": None, "evidence": evidence}


async def _document_evidence(session, kb_id: str, hits: list[dict]) -> list[dict]:
    """保持知识库排序，正文仅取当前文件和代次一致的分块。"""
    rows = await KnowledgeGraphRepository.retrieval_chunks(session, kb_id, [hit["metadata"]["chunk_id"] for hit in hits])
    evidence = []
    for hit in hits:
        meta = hit["metadata"]
        row = rows.get(meta["chunk_id"])
        if row is None or row["file_id"] != meta["file_id"] or row["generation"] != meta["generation"]:
            continue
        scores = {
            key: hit[key] for key in ("score", "hybrid_score", "bm25_score", "graph_score", "fusion_score", "rerank_score") if key in hit
        }
        evidence.append({**row, "score_type": hit["score_type"], "scores": scores})
    return evidence


async def get_evolution(
    kb_id: str, uid: str, *, baseline_frame_id: int | None = None, target_frame_id: int | None = None, include_graph: bool = False
) -> dict[str, Any]:
    """目标与基线都在本库查找；时序视图可选取同次比较的图数据，避免重复取实时图。"""
    async with pg_manager.get_async_session_context() as session:
        await research_repo.access(session, kb_id, uid)
        target = await frames_repo.get(session, kb_id, target_frame_id) if target_frame_id else None
        graph = target["graph"] if target else await frames_repo.projection(session, kb_id)
        frames = await frames_repo.list_recent(session, kb_id, limit=20, through=target_frame_id)
        if baseline_frame_id is not None and not any(fr["id"] == baseline_frame_id for fr in frames):
            explicit = await frames_repo.get(session, kb_id, baseline_frame_id)
            frames = [explicit, *frames]
    if target is not None and baseline_frame_id is None:
        frames = [fr for fr in frames if fr["id"] < target_frame_id]
    result = compute_temporal_evolution(graph, frames, baseline_frame_id=baseline_frame_id)
    if include_graph:
        base_id = (result["baseline_frame"] or {}).get("id")
        result["baseline_graph"] = next((fr["graph"] for fr in frames if fr["id"] == base_id), None)
        result["target_graph"] = graph
        result["target_frame_id"] = target_frame_id
    return result
