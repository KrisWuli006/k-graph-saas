"""历史帧只取当前可见实体与三元组，存储稳定业务 ID 而非 Neo4j 临时 ID。"""

from datetime import datetime

from sqlalchemy import case, func, literal, select, union

from k_graph_saas.modules.knowledge.models import (
    KnowledgeChunk,
    KnowledgeFile,
    KnowledgeGraphEntity,
    KnowledgeGraphEntityMention,
    KnowledgeGraphTriple,
    KnowledgeGraphTripleMention,
)
from k_graph_saas.modules.knowledge.research_models import ResearchFrame
from k_graph_saas.shared.errors import ResourceNotFoundError


async def projection(session, kb_id: str, *, query: str = "", chunk_ids: tuple[str, ...] = ()) -> dict:
    """只在检索时优先选命中与相邻实体；保存历史帧仍按稳定 ID 采样。"""
    chunk, file = KnowledgeChunk, KnowledgeFile
    visible = (
        (
            select(chunk.chunk_id)
            .join(file, (chunk.file_id == file.file_id) & (chunk.kb_id == file.kb_id))
            .where(
                chunk.kb_id == kb_id,
                chunk.graph_structure_indexed.is_(True),
                chunk.generation == file.active_generation,
                file.deleted_at.is_(None),
                file.is_folder.is_(False),
            )
        )
        .cte("visible")
        .prefix_with("NOT MATERIALIZED")
    )
    node, mention = KnowledgeGraphEntity, KnowledgeGraphEntityMention
    ids = select(mention.entity_id).join(visible, visible.c.chunk_id == mention.chunk_id).where(mention.kb_id == kb_id)
    edge, triple = KnowledgeGraphTriple, KnowledgeGraphTripleMention
    triples = select(triple.triple_id).join(visible, visible.c.chunk_id == triple.chunk_id).where(triple.kb_id == kb_id)
    # 只用规范名；已撤销的提及可能仍是实体最后一次写入的显示名。
    nodes = select(node.entity_id.label("id"), node.normalized_name.label("name"), node.label.label("type")).where(node.kb_id == kb_id)
    if query and not chunk_ids:
        has_source = ids.where(mention.entity_id == node.entity_id).correlate(node).limit(1).scalar_subquery().is_not(None)
        exact = nodes.where(node.normalized_name == query.lower(), has_source).order_by(node.entity_id).limit(501)
        exact_ids = list((await session.execute(exact)).scalars())
    else:
        exact_ids = []
    nodes = nodes.where(has_source if exact_ids else node.entity_id.in_(ids))
    edges = select(
        edge.triple_id.label("id"),
        edge.source_entity_id.label("source_id"),
        edge.target_entity_id.label("target_id"),
        edge.relation_type.label("type"),
    ).where(edge.kb_id == kb_id, edge.triple_id.in_(triples))

    if query:
        nodes, edges = _prioritize_matches(nodes, edges, visible, kb_id, query, chunk_ids, exact_ids)
    else:
        nodes = nodes.add_columns(literal(0).label("priority"))
        edges = edges.add_columns(literal(0).label("priority"))

    nodes = nodes.order_by("priority", node.entity_id).limit(501).cte("nodes")
    keys = select(nodes.c.id).order_by(nodes.c.priority, nodes.c.id).limit(500)
    edges = (
        edges.where(edge.source_entity_id.in_(keys), edge.target_entity_id.in_(keys))
        .order_by("priority", edge.triple_id)
        .limit(1001)
        .cte("edges")
    )
    nodes_json, edges_json = (
        await session.execute(
            select(
                select(func.json_agg(nodes.table_valued())).scalar_subquery(),
                select(func.json_agg(edges.table_valued())).scalar_subquery(),
            )
        )
    ).one()
    # json_agg 不保证输入顺序；按 SQL 的相同排序键去掉第 501/1001 条探测行。
    records = nodes_json or []
    links = edges_json or []
    for items, limit in ((records, 500), (links, 1000)):
        items.sort(key=lambda item: (item["priority"], item["id"]))
        for item in items[:limit]:
            del item["priority"]
    graph = {"nodes": records[:500], "edges": links[:1000], "limited": len(records) > 500 or len(links) > 1000}
    if chunk_ids:
        ranks = {item["id"]: item.pop("doc_rank") for item in graph["nodes"]}
        graph["seed_ranks"] = {key: rank for key, rank in ranks.items() if rank is not None}
    return graph


def _prioritize_matches(nodes, edges, visible, kb_id, query, chunk_ids, exact_ids):
    """在截断之前按实体名、文档提及、关系名及一跳邻接挑选候选。"""
    node, edge = KnowledgeGraphEntity, KnowledgeGraphTriple
    name = node.normalized_name
    query = query.lower()
    # 完整名称走 (kb_id, normalized_name, label) 索引。命中时避免按相似前缀重排全库。
    if exact_ids:
        relation_name = func.lower(edge.relation_type)
        by_relation = (func.strpos(relation_name, query) > 0) | (
            (func.length(relation_name) >= 2) & (func.strpos(query, relation_name) > 0)
        )
        by_endpoint = edge.source_entity_id.in_(exact_ids) | edge.target_entity_id.in_(exact_ids)
        related = edges.where(by_endpoint | by_relation).cte("related")
        neighbors = union(select(related.c.source_id), select(related.c.target_id))
        background = nodes.order_by(node.entity_id).limit(501).subquery()
        priority = case((node.entity_id.in_(exact_ids), 0), (node.entity_id.in_(neighbors), 1), else_=2)
        pool = union(
            select(background.c.id),
            select(related.c.source_id),
            select(related.c.target_id),
            select(node.entity_id).where(node.kb_id == kb_id, node.entity_id.in_(exact_ids)),
        )
        return (
            nodes.where(node.entity_id.in_(pool)).add_columns(priority.label("priority")),
            edges.add_columns(case((by_relation, 0), (by_endpoint, 1), else_=2).label("priority")),
        )

    # strpos 按字面量处理 % 和 _；中文问句可以直接包含一个完整实体名。
    named = (func.strpos(name, query) > 0) | ((func.length(name) >= 2) & (func.strpos(query, name) > 0))
    priority = [(name == query, 0)]
    if chunk_ids:
        mention = KnowledgeGraphEntityMention
        rank = case({cid: i for i, cid in enumerate(chunk_ids, 1)}, value=mention.chunk_id)
        hits = (
            select(mention.entity_id, func.min(rank).label("doc_rank"))
            .join(visible, visible.c.chunk_id == mention.chunk_id)
            .where(mention.kb_id == kb_id, mention.chunk_id.in_(chunk_ids))
            .group_by(mention.entity_id)
            .cte("hits")
        )
        nodes = nodes.outerjoin(hits, hits.c.entity_id == node.entity_id).add_columns(hits.c.doc_rank)
        named = named | hits.c.doc_rank.is_not(None)
        priority.append((hits.c.doc_rank.is_not(None), hits.c.doc_rank))
    priority.append((named, 21))
    seeds = nodes.where(named).cte("seeds")
    keys = select(seeds.c.id)
    rel = func.lower(edge.relation_type)
    by_relation = (func.strpos(rel, query) > 0) | ((func.length(rel) >= 2) & (func.strpos(query, rel) > 0))
    by_endpoint = edge.source_entity_id.in_(keys) | edge.target_entity_id.in_(keys)
    related = edges.where(by_relation | by_endpoint).cte("related")
    neighbors = union(select(related.c.source_id), select(related.c.target_id))
    priority.append((node.entity_id.in_(neighbors), 22))
    return (
        nodes.add_columns(case(*priority, else_=23).label("priority")),
        edges.add_columns(case((by_relation, 0), (by_endpoint, 1), else_=2).label("priority")),
    )


async def at_time(session, kb_id: str, as_of: datetime) -> dict:
    """读取不晚于截止时刻的最近一帧；没有快照时不回退实时图。"""
    frame = await session.scalar(
        select(ResearchFrame)
        .where(ResearchFrame.kb_id == kb_id, ResearchFrame.captured_at <= as_of)
        .order_by(ResearchFrame.captured_at.desc(), ResearchFrame.id.desc())
        .limit(1)
    )
    if frame is None:
        raise ResourceNotFoundError("该时刻及之前没有图谱快照")
    return {"id": frame.id, "captured_at": frame.captured_at, "title": frame.title, "graph": frame.graph}


async def save(session, kb_id, title, graph, digest):
    """相邻相同拓扑复用当前帧，不生成重复历史。"""
    previous = await session.scalar(select(ResearchFrame).where(ResearchFrame.kb_id == kb_id).order_by(ResearchFrame.id.desc()).limit(1))
    if previous and previous.digest == digest:
        return {"id": previous.id, "created": False}
    frame = ResearchFrame(
        kb_id=kb_id, title=title, graph=graph, digest=digest, node_count=len(graph["nodes"]), edge_count=len(graph["edges"])
    )
    session.add(frame)
    await session.flush()
    return {"id": frame.id, "created": True}


async def get(session, kb_id, frame_id):
    """只读取当前知识库的历史帧。"""
    frame = await session.scalar(select(ResearchFrame).where(ResearchFrame.kb_id == kb_id, ResearchFrame.id == frame_id))
    if not frame:
        raise ResourceNotFoundError("快照不存在")
    return {"id": frame.id, "captured_at": frame.captured_at, "title": frame.title, "graph": frame.graph}


async def list_recent(session, kb_id: str, limit: int = 20, *, through: int | None = None) -> list[dict]:
    """按时间正序返回最近若干历史帧（含图拓扑），用于时序演化与冲突分析。"""
    bounded = max(1, min(limit, 30))
    query = select(ResearchFrame).where(ResearchFrame.kb_id == kb_id)
    if through is not None:
        query = query.where(ResearchFrame.id <= through)
    rows = (await session.scalars(query.order_by(ResearchFrame.id.desc()).limit(bounded))).all()
    rows.reverse()
    return [
        {
            "id": row.id,
            "title": row.title,
            "captured_at": row.captured_at,
            "node_count": row.node_count,
            "edge_count": row.edge_count,
            "graph": row.graph,
        }
        for row in rows
    ]


async def earlier_metadata(session, kb_id: str, before: int) -> dict:
    """分页读取更早的帧目录，不取图谱正文。"""
    rows = (
        (
            await session.execute(
                select(ResearchFrame.id, ResearchFrame.title, ResearchFrame.captured_at)
                .where(ResearchFrame.kb_id == kb_id, ResearchFrame.id < before)
                .order_by(ResearchFrame.id.desc())
                .limit(21)
            )
        )
        .mappings()
        .all()
    )
    return {"items": [dict(r) for r in reversed(rows[:20])], "has_more": len(rows) > 20}
