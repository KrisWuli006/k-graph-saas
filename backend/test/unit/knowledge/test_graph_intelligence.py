"""图谱深度洞察、双层 RRF 检索与时序冲突检测单元测试。"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from pydantic import ValidationError

from k_graph_saas.modules.knowledge.services import graph_intelligence as graph_intelligence_module
from k_graph_saas.modules.knowledge.services.graph_intelligence import (
    DualRetrieveRequest,
    _match_score,
    _tokenize,
    compute_dual_retrieve,
    compute_graph_insights,
    compute_pagerank,
    compute_temporal_evolution,
    get_evolution,
)


def _sample_two_community_graph() -> dict:
    """构造两个清晰社区 + 跨社区桥梁实体 + 一个孤立实体的测试图谱。"""
    nodes = [
        # 社区 A：冷链供应与生产
        {"id": "a1", "name": "青禾牧场", "type": "Supplier"},
        {"id": "a2", "name": "原奶批次B01", "type": "Batch"},
        {"id": "a3", "name": "华东质检中心", "type": "Inspection"},
        {"id": "a4", "name": "鲜达冷链车队", "type": "Logistics"},
        # 社区 B：仓储与终端门店
        {"id": "b1", "name": "浦东智能冷仓", "type": "Warehouse"},
        {"id": "b2", "name": "滨江旗舰店", "type": "Store"},
        {"id": "b3", "name": "静安社区店", "type": "Store"},
        {"id": "b4", "name": "徐汇会员店", "type": "Store"},
        # 孤立实体
        {"id": "iso1", "name": "未关联备忘", "type": "Note"},
    ]
    edges = [
        # 社区 A 稠密内部边
        {"id": "e1", "source_id": "a1", "target_id": "a2", "type": "PRODUCED"},
        {"id": "e2", "source_id": "a2", "target_id": "a3", "type": "INSPECTED_BY"},
        {"id": "e3", "source_id": "a1", "target_id": "a3", "type": "CERTIFIED_BY"},
        {"id": "e4", "source_id": "a2", "target_id": "a4", "type": "SHIPPED_VIA"},
        {"id": "e5", "source_id": "a1", "target_id": "a4", "type": "CONTRACTS"},
        # 跨社区唯一桥梁边：a4 <-> b1
        {"id": "bridge1", "source_id": "a4", "target_id": "b1", "type": "ARRIVED_AT"},
        # 社区 B 稠密内部边
        {"id": "e6", "source_id": "b1", "target_id": "b2", "type": "DELIVERED_TO"},
        {"id": "e7", "source_id": "b1", "target_id": "b3", "type": "DELIVERED_TO"},
        {"id": "e8", "source_id": "b1", "target_id": "b4", "type": "DELIVERED_TO"},
        {"id": "e9", "source_id": "b2", "target_id": "b3", "type": "TRANSFERS"},
        {"id": "e10", "source_id": "b3", "target_id": "b4", "type": "TRANSFERS"},
    ]
    return {"nodes": nodes, "edges": edges, "limited": False}


def test_graph_insights_detects_communities_hubs_bridges_and_orphans():
    graph = _sample_two_community_graph()
    result = compute_graph_insights(graph)

    assert result["summary"]["node_count"] == 9
    assert result["summary"]["edge_count"] == 11
    assert result["summary"]["connected_components"] == 2
    assert result["summary"]["community_count"] >= 2

    # 孤立节点应被准确检出并计入健康度
    assert result["health"]["orphan_count"] == 1
    assert result["health"]["orphans"][0]["id"] == "iso1"
    assert 40 <= result["health"]["score"] <= 100

    # PageRank 枢纽应包含高连接度节点（如浦东智能冷仓 / 青禾牧场）
    hub_ids = {hub["id"] for hub in result["top_hubs"][:4]}
    assert "b1" in hub_ids

    # 跨社区桥梁实体应包含 a4 或 b1
    bridge_ids = {b["id"] for b in result["bridge_entities"]}
    assert bridge_ids & {"a4", "b1"}


def test_graph_insights_handles_empty_graph():
    result = compute_graph_insights({"nodes": [], "edges": []})
    assert result["summary"]["node_count"] == 0
    assert result["health"]["score"] == 0
    assert result["communities"] == []
    assert result["health"]["recommendations"]


def test_pagerank_sums_to_one_and_is_deterministic():
    graph = _sample_two_community_graph()
    pr1 = compute_pagerank(graph["nodes"], graph["edges"])
    pr2 = compute_pagerank(graph["nodes"], graph["edges"])
    assert pr1 == pr2
    assert abs(sum(pr1.values()) - 1.0) < 0.01


def test_dual_retrieve_rrf_combines_local_and_global_channels():
    graph = _sample_two_community_graph()
    req = DualRetrieveRequest(query="青禾牧场 原奶批次", mode="hybrid", max_entities=6, max_communities=3, max_hops=2)
    res = compute_dual_retrieve(graph, req)

    assert res["mode"] == "hybrid"
    assert any(e["id"] == "a1" for e in res["local_entities"])
    assert len(res["local_triples"]) >= 1
    assert len(res["global_communities"]) >= 1
    assert len(res["fused_entities"]) >= 1
    # 命中本地与全局双通道的实体应标记 ["global", "local"]
    top_channels = [set(e["channels"]) for e in res["fused_entities"]]
    assert any({"local", "global"} <= ch for ch in top_channels)
    assert "全局社区主题" in res["fused_context_markdown"]
    assert "本地实体事实关系" in res["fused_context_markdown"]

    # Local-only 与 Global-only 模式应保持各自通道隔离
    local_only = compute_dual_retrieve(graph, DualRetrieveRequest(query="青禾牧场", mode="local"))
    assert local_only["global_communities"] == []
    assert local_only["local_entities"]

    global_only = compute_dual_retrieve(graph, DualRetrieveRequest(query="冷链 仓储 门店", mode="global"))
    assert global_only["local_entities"] == []
    assert global_only["global_communities"]


def test_dual_retrieve_rejects_extra_fields():
    with pytest.raises(ValidationError):
        DualRetrieveRequest.model_validate({"query": "test", "unknown": True})


def test_temporal_evolution_detects_emerged_retired_and_fact_conflicts():
    baseline_graph = {
        "nodes": [
            {"id": "n1", "name": "青禾牧场", "type": "Supplier"},
            {"id": "n2", "name": "冷链车队A", "type": "Logistics"},
            {"id": "n3", "name": "旧合作仓库", "type": "Warehouse"},
            {"id": "n4", "name": "滨江旗舰店", "type": "Store"},
        ],
        "edges": [
            {"id": "e1", "source_id": "n1", "target_id": "n2", "type": "SUPPLIES"},
            {"id": "e2", "source_id": "n2", "target_id": "n3", "type": "ARRIVED_AT"},
            {"id": "e3", "source_id": "n1", "target_id": "n4", "type": "PARTNERS_WITH"},
        ],
    }
    current_graph = {
        "nodes": [
            {"id": "n1", "name": "青禾牧场", "type": "Supplier"},
            {"id": "n2", "name": "冷链车队A", "type": "Logistics"},
            {"id": "n4", "name": "滨江旗舰店", "type": "Store"},
            {"id": "n5", "name": "浦东智能冷仓", "type": "Warehouse"},
        ],
        "edges": [
            {"id": "e1", "source_id": "n1", "target_id": "n2", "type": "SUPPLIES"},
            # target_drift: n2 ARRIVED_AT target 从 旧合作仓库 -> 浦东智能冷仓
            {"id": "e2_new", "source_id": "n2", "target_id": "n5", "type": "ARRIVED_AT"},
            # relation_mutation: n1 -> n4 关系从 PARTNERS_WITH -> SUSPENDED
            {"id": "e3_new", "source_id": "n1", "target_id": "n4", "type": "SUSPENDED"},
        ],
    }
    frames = [
        {
            "id": 10,
            "title": "2026-12-01 基线",
            "captured_at": datetime(2026, 12, 1, tzinfo=UTC),
            "graph": baseline_graph,
        }
    ]

    evo = compute_temporal_evolution(current_graph, frames)
    assert evo["baseline_frame"]["id"] == 10
    assert [e["id"] for e in evo["emerged_entities"]] == ["n5"]
    assert [e["id"] for e in evo["retired_entities"]] == ["n3"]
    assert len(evo["new_relations"]) == 2
    assert len(evo["invalidated_relations"]) == 2

    conflict_kinds = {c["kind"] for c in evo["fact_conflicts"]}
    assert "relation_mutation" in conflict_kinds
    assert "target_drift" in conflict_kinds
    assert len(evo["timeline"]) == 1


def test_tokenize_keeps_cjk_boundaries_and_avoids_single_char_noise():
    assert "青禾" in _tokenize("青禾牧场")
    assert "青禾" not in _tokenize("青 禾")
    assert _match_score("冷链", _tokenize("冷链"), "冷藏") == 0.0
    assert _match_score("冷", _tokenize("冷"), "冷藏") > 0.0


def test_dual_retrieve_does_not_emit_dangling_triples_when_node_cap_reached():
    nodes = [
        {"id": "s", "name": "SeedNode", "type": "SpecialMarker"},
        *[{"id": f"n{idx}", "name": f"Node{idx}", "type": "Entity"} for idx in range(1, 8)],
    ]
    edges = [
        {"id": f"e{idx}", "source_id": "s", "target_id": f"n{idx}", "type": "LINKS"}
        for idx in range(1, 7)
    ]
    edges.append({"id": "e0", "source_id": "s", "target_id": "n7", "type": "LINKS"})

    result = compute_dual_retrieve(
        {"nodes": nodes, "edges": edges},
        DualRetrieveRequest(query="SpecialMarker", mode="local", max_entities=2, max_hops=1),
    )

    triple_ids = [t["id"] for t in result["local_triples"]]
    assert triple_ids == ["e1", "e2", "e3", "e4"]
    assert all(t["target_id"] in {f"n{idx}" for idx in range(1, 6)} for t in result["local_triples"])


@pytest.mark.asyncio
async def test_get_evolution_rejects_baseline_newer_than_target(monkeypatch):
    from unittest.mock import AsyncMock

    class _SessionContext:
        async def __aenter__(self):
            return object()

        async def __aexit__(self, *_args):
            return False

    monkeypatch.setattr(graph_intelligence_module.pg_manager, "get_async_session_context", lambda: _SessionContext())
    monkeypatch.setattr(graph_intelligence_module.research_repo, "access", AsyncMock())
    monkeypatch.setattr(graph_intelligence_module.frames_repo, "get", AsyncMock())

    with pytest.raises(graph_intelligence_module.InvalidInputError):
        await get_evolution("kb_test", "uid_test", baseline_frame_id=10, target_frame_id=5)

    graph_intelligence_module.frames_repo.get.assert_not_awaited()
