from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from k_graph_saas.modules.knowledge.graphs.milvus_graph_vector_store import MilvusGraphVectorStore
from k_graph_saas.modules.knowledge.graphs.service import KnowledgeGraphService

pytestmark = pytest.mark.usefixtures("milvus_graph_projection_lock")


def test_milvus_graph_service_delete_file_graph_uses_scoped_streaming_queries():
    tx = MagicMock()
    session = MagicMock()
    session.__enter__.return_value = session
    session.execute_write.side_effect = lambda func: func(tx)
    driver = MagicMock()
    driver.session.return_value = session
    service = KnowledgeGraphService(neo4j_connection=SimpleNamespace(driver=driver))

    service._delete_file_graph_from_neo4j("kb_test", "file_1", ["chunk_1"])

    queries = [call.args[0] for call in tx.run.call_args_list]
    assert len(queries) == 3
    cleanup_query = queries[1]
    assert "file_id: $file_id" in cleanup_query
    assert "DELETE m" in cleanup_query
    assert "WITH DISTINCT e" in cleanup_query
    assert "collect(" not in cleanup_query
    assert "MATCH (e:Entity:MilvusKB:`kb_test` {kb_id: $kb_id})" not in cleanup_query
    assert "DETACH DELETE c" in queries[2]
    assert all("IN $chunk_ids" in query for query in queries)
    assert all(call.kwargs["chunk_ids"] == ["chunk_1"] for call in tx.run.call_args_list)


def _node(nid):
    """模拟 Neo4j 驱动返回的节点。"""
    return SimpleNamespace(element_id=nid, labels=["Entity"], items=lambda: {"name": nid}.items())


def _edge(source, target, key):
    """模拟有方向和稳定 ID 的关系。"""
    return SimpleNamespace(element_id=key, type="RELATION", start_node=source, end_node=target, items=lambda: {}.items())


def _graph_service(*responses):
    """按查询顺序提供事务行，结果由实际服务裁剪和归一化。"""
    driver = MagicMock()
    tx = driver.session.return_value.__enter__.return_value.begin_transaction.return_value.__enter__.return_value
    tx.run.side_effect = responses
    return KnowledgeGraphService(neo4j_connection=SimpleNamespace(driver=driver))


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [-1, 0, 1, 2, 3, 4])
async def test_graph_budget_keeps_matches_then_rotates_neighbors(limit):
    """数据库返回顺序不决定起点优先级；截断不能保留没有端点的边。"""
    a, b, x, y, z = map(_node, "abxyz")
    service = _graph_service(
        [{"n": a}, {"n": b}][:limit],
        [
            {"origin": "b", "neighbors": [(y, _edge(y, b, "yb"))]},
            {"origin": "a", "neighbors": [(x, _edge(a, x, "ax")), (z, _edge(a, z, "az"))]},
        ],
    )
    result = await service.query_nodes("kb_test", keyword="match", max_nodes=limit, max_depth=1)
    assert [n["id"] for n in result["nodes"]] == list("abxy")[: max(0, limit)]
    assert [e["id"] for e in result["edges"]] == ["ax", "yb"][: max(0, limit - 2)]


@pytest.mark.asyncio
async def test_edge_between_matches_does_not_use_the_neighbors_turn():
    """第二个起点回访第一个命中时仍能在本轮添加自己的邻居。"""
    a, b, x, y, z = map(_node, "abxyz")
    ab = _edge(a, b, "ab")
    service = _graph_service(
        [{"n": a}, {"n": b}],
        [
            {"origin": "a", "neighbors": [(x, _edge(a, x, "ax")), (y, _edge(a, y, "ay")), (b, ab)]},
            {"origin": "b", "neighbors": [(a, ab), (z, _edge(b, z, "bz"))]},
        ],
    )
    result = await service.query_nodes("kb_test", keyword="match", max_nodes=4)
    assert [n["id"] for n in result["nodes"]] == list("abxz")
    assert {e["id"] for e in result["edges"]} == {"ab", "ax", "bz"}


@pytest.mark.asyncio
async def test_overview_skips_a_pair_if_only_one_slot_remains():
    """剩一个位置时，选择现有节点的邻居，不要添加一对新端点的一半。"""
    a, b, x, y, z = map(_node, "abxyz")
    service = _graph_service(
        [{"n": a}, {"n": b}, {"n": x}],
        [
            {"origin": "a", "neighbors": [(x, _edge(a, x, "ax")), (y, _edge(a, y, "ay"))]},
            {"origin": "b", "neighbors": [(z, _edge(b, z, "bz"))]},
        ],
    )
    result = await service.query_nodes("kb_test", keyword="*", max_nodes=3)
    assert [n["id"] for n in result["nodes"]] == list("axy")
    assert {e["id"] for e in result["edges"]} == {"ax", "ay"}


@pytest.mark.asyncio
async def test_graph_depth_cap_keeps_a_path_and_deduplicates_reverse_visits():
    """三跳以内保留路径和原始方向；回访同一关系不产生重复边。"""
    a, b, c, d = map(_node, "abcd")
    ab = _edge(a, b, "ab")
    service = _graph_service(
        [{"n": a}],
        [{"origin": "a", "neighbors": [(b, ab)]}],
        [{"origin": "b", "neighbors": [(a, ab), (c, _edge(b, c, "bc"))]}],
        [{"origin": "c", "neighbors": [(d, _edge(c, d, "cd"))]}],
    )
    result = await service.query_nodes("kb_test", keyword="a", max_nodes=5, max_depth=100)
    assert [n["id"] for n in result["nodes"]] == list("abcd")
    assert [e["id"] for e in result["edges"]] == ["ab", "bc", "cd"]


@pytest.mark.asyncio
async def test_excess_parallel_edges_do_not_hide_new_nodes():
    """旧节点间有大量平行边时，截边仍保留新节点的来源。"""
    a, b, c = map(_node, "abc")
    pairs = [(b, _edge(a, b, str(i))) for i in range(8)]
    service = _graph_service([{"n": a}], [{"origin": "a", "neighbors": [*pairs, (c, _edge(a, c, "ac"))]}])
    result = await service.query_nodes("kb_test", keyword="a", max_nodes=3)
    assert len(result["edges"]) == 6
    assert {edge["target_id"] for edge in result["edges"]} == {"b", "c"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "kwargs", "expected"),
    [
        ("query_nodes", {"keyword": "test"}, {"nodes": [], "edges": []}),
        ("get_labels", {}, []),
        ("get_stats", {}, {"total_nodes": 0, "total_edges": 0, "entity_types": []}),
    ],
)
async def test_milvus_graph_service_early_returns_empty_for_missing_kb_id(method, kwargs, expected):
    service = KnowledgeGraphService()
    assert await getattr(service, method)(kb_id=None, **kwargs) == expected


@pytest.mark.parametrize("operation", ["has_collection", "drop_collection"])
def test_drop_graph_collections_propagates_storage_failure(monkeypatch, operation):
    """图集合检查或删除失败必须向上传播。"""
    from k_graph_saas.modules.knowledge.graphs import milvus_graph_vector_store as module

    store = MilvusGraphVectorStore.__new__(MilvusGraphVectorStore)
    store.connection_alias = "test"
    error = RuntimeError("Milvus unavailable")
    monkeypatch.setattr(module.utility, "has_collection", MagicMock(return_value=True))
    monkeypatch.setattr(module.utility, operation, MagicMock(side_effect=error))

    with pytest.raises(RuntimeError) as caught:
        store.drop_graph_collections("kb_test")

    assert caught.value is error


def test_graph_ppr_ranks_chunk_nodes_from_seed_entities():
    """查询图中的实体种子能够按 PPR 找到关联 chunk。"""
    subgraph = {
        "nodes": [
            {"id": "e1", "type": "Entity", "properties": {"entity_id": "seed"}},
            {"id": "c1", "type": "Chunk", "properties": {"chunk_id": "chunk_a"}},
            {"id": "e2", "type": "Entity", "properties": {"entity_id": "other"}},
            {"id": "c2", "type": "Chunk", "properties": {"chunk_id": "chunk_b"}},
        ],
        "edges": [
            {"source_id": "e1", "target_id": "c1"},
            {"source_id": "e1", "target_id": "e2"},
            {"source_id": "e2", "target_id": "c2"},
        ],
    }

    ranked = KnowledgeGraphService.rank_chunks_by_ppr(subgraph, {"seed": 1.0}, top_k=2, damping=0.85)

    assert [chunk_id for chunk_id, _ in ranked] == ["chunk_a", "chunk_b"]


async def test_delete_file_graph_initializes_vector_store_outside_event_loop(monkeypatch):
    """首次删除将同步客户端初始化移出事件循环，完成两种投影清理。"""
    import threading
    from contextlib import asynccontextmanager
    from unittest.mock import AsyncMock

    import k_graph_saas.modules.knowledge.graphs.service as module

    loop_thread = threading.get_ident()
    store = SimpleNamespace(delete_graph_records=AsyncMock())
    initialized_threads = []

    def create_store():
        """记录构造线程，拒绝事件循环内初始化。"""
        initialized_threads.append(threading.get_ident())
        assert threading.get_ident() != loop_thread, "网络客户端在事件循环内初始化"
        return store

    @asynccontextmanager
    async def references(_file_id, *, generation, restored_entities, additional_entity_ids, additional_triple_ids):
        """提供本次删除的文件图谱引用。"""
        assert generation == 2
        yield ["entity-1"], ["triple-1"], ["chunk-1"]

    monkeypatch.setattr(module, "MilvusGraphVectorStore", create_store)
    service = KnowledgeGraphService(
        graph_repo=SimpleNamespace(
            delete_file_references=references, file_entity_sources=AsyncMock(return_value=[]), delete_orphan_records=AsyncMock()
        ),
        chunk_repo=SimpleNamespace(list_ids_by_file_generation=AsyncMock(return_value=["chunk-1"])),
    )
    service._file_graph_record_ids = lambda *args: ([], [])
    deleted = []
    service._delete_file_graph_from_neo4j = lambda *args: deleted.append(args)
    await service.delete_file_graph("kb-1", "file-1", generation=2)
    assert initialized_threads and initialized_threads[0] != loop_thread
    store.delete_graph_records.assert_awaited_once_with("kb-1", entity_ids=["entity-1"], triple_ids=["triple-1"])
    assert deleted == [("kb-1", "file-1", ["chunk-1"], [])]
