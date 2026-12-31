"""在真实 Neo4j 上核对节点预算与 PPR 召回；文件可见性另由 test_file_subgraph 覆盖。"""

from uuid import uuid4

import pytest

from k_graph_saas.modules.knowledge.graphs.service import KnowledgeGraphService

pytestmark = [pytest.mark.integration, pytest.mark.self_managed_resources, pytest.mark.asyncio]


@pytest.fixture
def graph(monkeypatch):
    """每例只写独立标签；模拟 PG 已确认本例全部投影可见，避免过滤掩盖错误路径。"""
    kb = f"pytest_neighborhood_{uuid4().hex}"
    service = KnowledgeGraphService(kb_id=kb)

    async def visible(kb_id, chunk_ids, entity_ids):
        assert kb_id == kb
        return set(chunk_ids), set(entity_ids)

    monkeypatch.setattr(service.graph_repo, "visible_graph_ids", visible)
    with service.driver.session() as session:
        try:
            yield service, session, kb
        finally:
            for label in (kb, f"{kb}_other"):
                session.run(f"MATCH (n:MilvusKB:`{label}`) DETACH DELETE n").consume()


def _seed_documents(session, kb):
    """两个命中实体分别关联 24 和 1 个来源。"""
    session.run(
        f"""
        CREATE (a:Entity:MilvusKB:`{kb}` {{entity_id:'a', name:'Seed-A', normalized_name:'seed-a', source_chunk_id:'a1'}}),
               (b:Entity:MilvusKB:`{kb}` {{entity_id:'b', name:'Seed-B', normalized_name:'seed-b', source_chunk_id:'b1'}}),
               (:Chunk:MilvusKB:`{kb}` {{chunk_id:'b1'}})-[:MENTIONS {{chunk_id:'b1'}}]->(b)
        WITH a
        UNWIND range(1, 24) AS i
        CREATE (:Chunk:MilvusKB:`{kb}` {{chunk_id:'a'+toString(i)}})-[:MENTIONS {{chunk_id:'a'+toString(i)}}]->(a)
        """
    ).consume()


async def test_small_budget_keeps_both_matches_and_one_source_each(graph):
    """四个位置先给两个命中，再给各自一个来源，边保持原始方向。"""
    service, session, kb = graph
    _seed_documents(session, kb)
    result = await service.query_nodes(keyword="Seed-", max_nodes=4, max_depth=1)
    nodes = result["nodes"]
    assert [n["name"] for n in nodes] == ["Seed-A", "Seed-B", "a1", "b1"]
    names = {n["id"]: n["name"] for n in nodes}
    assert [(names[e["source_id"]], names[e["target_id"]]) for e in result["edges"]] == [("a1", "Seed-A"), ("b1", "Seed-B")]
    assert await service.query_nodes(keyword="Seed-", max_nodes=4, max_depth=1) == result


async def test_single_match_can_use_the_available_budget_for_ppr(graph):
    """有足够的节点名额时，不用固定的每起点四条或十条路径截断候选。"""
    service, session, kb = graph
    _seed_documents(session, kb)
    result = await service.query_nodes(keyword="Seed-A", max_nodes=30, max_depth=1)
    assert len(result["nodes"]) == 25
    assert len(result["edges"]) == 24
    ranked = await service.query_and_rank_chunks_by_ppr(kb, {"a": 1.0}, max_nodes=30, top_k=20, damping=0.85)
    assert len({chunk_id for chunk_id, score in ranked if score > 0}) == 20
    assert all(chunk_id.startswith("a") for chunk_id, _ in ranked)


async def test_isolated_seeds_survive_without_crossing_another_library(graph):
    """两端同库也不能通过另一库的节点连接；无边的独立起点仍保留。"""
    service, session, kb = graph
    session.run(
        f"""
        CREATE (a:Entity:MilvusKB:`{kb}` {{entity_id:'a', name:'A', normalized_name:'A'}}),
               (b:Entity:MilvusKB:`{kb}` {{entity_id:'b', name:'B', normalized_name:'B'}}),
               (x:Entity:MilvusKB:`{kb}_other` {{entity_id:'x', name:'X', normalized_name:'X'}}),
               (z:Entity:MilvusKB:`{kb}` {{entity_id:'z', name:'Z', normalized_name:'Z'}}),
               (a)-[:RELATION {{chunk_id:'c'}}]->(x)-[:RELATION {{chunk_id:'d'}}]->(z)
        """
    ).consume()
    result = await service.query_seed_subgraph(kb, entity_ids=["b", "a", "b"], max_nodes=10)
    assert {n["name"] for n in result["nodes"]} == {"A", "B"}
    assert result["edges"] == []


async def test_hops_and_exclusion_apply_to_intermediate_chunks(graph):
    """中间 Chunk 不得作为隐藏跳板；深度为零只返回命中，深度最多三跳。"""
    service, session, kb = graph
    session.run(
        f"""
        CREATE (a:Entity:MilvusKB:`{kb}` {{entity_id:'a', name:'Root', normalized_name:'Root'}}),
               (c:Chunk:MilvusKB:`{kb}` {{chunk_id:'c'}}),
               (b:Entity:MilvusKB:`{kb}` {{entity_id:'b', name:'B', normalized_name:'B'}}),
               (d:Entity:MilvusKB:`{kb}` {{entity_id:'d', name:'D', normalized_name:'D'}}),
               (e:Entity:MilvusKB:`{kb}` {{entity_id:'e', name:'E', normalized_name:'E'}}),
               (a)<-[:MENTIONS {{chunk_id:'c'}}]-(c)-[:MENTIONS {{chunk_id:'c'}}]->(b),
               (b)-[:RELATION {{chunk_id:'c'}}]->(d)-[:RELATION {{chunk_id:'c'}}]->(e)
        """
    ).consume()
    for depth, expected in [(0, ["Root"]), (1, ["Root", "c"]), (2, ["Root", "c", "B"]), (5, ["Root", "c", "B", "D"])]:
        result = await service.query_nodes(keyword="Root", max_depth=depth)
        assert [n["name"] for n in result["nodes"]] == expected
        assert len(result["edges"]) == len(expected) - 1
    result = await service.query_nodes(keyword="Root", max_depth=3, exclude_chunk=True)
    assert [n["name"] for n in result["nodes"]] == ["Root"]
    assert result["edges"] == []


async def test_overview_and_weighted_ppr_do_not_fill_all_slots_with_seeds(graph):
    """默认画布应有关系，两个候选位置仍能召回高权重起点的分块。"""
    service, session, kb = graph
    _seed_documents(session, kb)
    result = await service.query_nodes(keyword="*", max_nodes=2)
    assert len(result["nodes"]) == 2
    assert len(result["edges"]) == 1
    ranked = await service.query_and_rank_chunks_by_ppr(kb, {"a": 0.1, "b": 0.9}, max_nodes=2, top_k=1, damping=0.85)
    assert [cid for cid, _ in ranked] == ["b1"]


async def test_missing_high_weight_seed_does_not_consume_a_slot(graph):
    """已不存在的高权重实体不能挤掉能召回来源的实体。"""
    service, session, kb = graph
    _seed_documents(session, kb)
    ranked = await service.query_and_rank_chunks_by_ppr(kb, {"missing": 0.9, "b": 0.1}, max_nodes=2, top_k=1, damping=0.85)
    assert [cid for cid, _ in ranked] == ["b1"]
