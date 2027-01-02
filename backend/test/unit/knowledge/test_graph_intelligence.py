"""图谱深度洞察、双层 RRF 检索与时序冲突检测单元测试。"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from pydantic import ValidationError

from k_graph_saas.modules.knowledge.services.graph_intelligence import (
    DualRetrieveRequest,
    compute_dual_retrieve,
    compute_graph_insights,
    compute_pagerank,
    compute_temporal_evolution,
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


@pytest.mark.parametrize("mode", ["local", "global", "hybrid"])
def test_dual_no_match_does_not_invent_facts_or_bridges(mode):
    """无命中不以枢纽、无关社区、跨标点拼出的二元词补位。"""
    graph = _sample_two_community_graph()
    for query in ("不存在的月球基地", "unrelated-planet", "青，禾", "冷月"):
        result = compute_dual_retrieve(graph, DualRetrieveRequest(query=query, mode=mode))
        for field in ("local_entities", "local_triples", "global_communities", "fused_entities"):
            assert result[field] == []
        assert "青禾牧场" not in result["fused_context_markdown"]
        assert "未命中" in result["fused_context_markdown"]


def test_dual_searches_all_communities_and_keeps_exact_match():
    """不能使用概览的前 24 个社区或让同前缀编号压掉精确实体。"""
    graph = {"nodes": [{"id": str(i), "name": f"站点{i:04}"} for i in range(500)], "edges": [], "limited": True}
    result = compute_dual_retrieve(graph, DualRetrieveRequest(query="站点0499", max_entities=1))
    assert result["local_entities"][0]["id"] == "499"
    assert result["fused_entities"][0]["id"] == "499"
    assert result["global_communities"][0]["label"] == "站点0499 社区"
    assert result["limited"] is True
    assert "截断" in result["fused_context_markdown"]


def test_local_hop_budget_starts_at_matched_entity_not_both_ends():
    """按实体命中时，第一跳的对端不能变成另一个起点。"""
    graph = {
        "nodes": [{"id": name, "name": name} for name in ("起点", "中间", "终点")],
        "edges": [{"id": "ab", "source": "起点", "target": "中间"}, {"id": "bc", "source": "中间", "target": "终点"}],
    }
    result = compute_dual_retrieve(graph, DualRetrieveRequest(query="起点", mode="local", max_hops=1))
    assert [item["id"] for item in result["local_triples"]] == ["ab"]
    assert "终点" not in result["fused_context_markdown"]
    assert compute_dual_retrieve(graph, DualRetrieveRequest(query="概览"))["global_communities"]


def test_exact_entity_match_does_not_hide_a_same_named_relation():
    """实体名和关系类型同名时，两种命中都进入候选。"""
    graph = {
        "nodes": [{"id": name, "name": name} for name in ("投资", "甲方", "乙方")],
        "edges": [{"id": "ab", "source": "甲方", "target": "乙方", "type": "投资"}],
    }
    result = compute_dual_retrieve(graph, DualRetrieveRequest(query="投资", mode="local"))
    assert {item["id"] for item in result["local_entities"]} >= {"投资", "甲方", "乙方"}
    assert [item["id"] for item in result["local_triples"]] == ["ab"]


@pytest.mark.parametrize("value", ["2026-12-01 11:30:00+08:00", "2026-12-01T11:30:00+08:60", "2026-12-01X11:30:00Z"])
def test_as_of_requires_rfc3339_timezone(value):
    """历史截止时间拒绝非 RFC3339 分隔符和无效时区分钟。"""
    with pytest.raises(ValidationError):
        DualRetrieveRequest(query="历史", as_of=value)


def test_dense_community_preserves_exact_name_outside_pagerank_preview():
    """精确编号在社区摘要之外时也排在第一，不召回相同前缀的其他起点。"""
    nodes = [{"id": str(i), "name": f"站点{i:04}"} for i in range(40)]
    edges = [{"source": "0", "target": str(i)} for i in range(1, 40)]
    result = compute_dual_retrieve({"nodes": nodes, "edges": edges}, DualRetrieveRequest(query="站点0039", max_hops=1))
    assert [n["id"] for n in result["local_entities"]] == ["39"]
    assert result["fused_entities"][0]["id"] == "39"
    assert [t["target_id"] for t in result["local_triples"]] == ["39"]
