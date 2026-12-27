"""真实 Neo4j 下的子图查询 seed 保留、per-seed 预算与跨 KB 中间节点约束。"""

from __future__ import annotations

from uuid import uuid4

import pytest

from k_graph_saas.infrastructure.neo4j import get_shared_neo4j_connection, safe_neo4j_label
from k_graph_saas.modules.knowledge.graphs.service import KnowledgeGraphService

pytestmark = [pytest.mark.integration, pytest.mark.self_managed_resources]


def _cleanup(driver, *labels: str) -> None:
    with driver.session() as session:
        for label in labels:
            session.run(f"MATCH (n:MilvusKB:`{label}`) DETACH DELETE n").consume()


def test_query_nodes_keeps_seeds_first_and_bounds_paths_per_seed():
    kb_id = f"pytest_seed_budget_{uuid4().hex}"
    label = safe_neo4j_label(kb_id)
    connection = get_shared_neo4j_connection()
    service = KnowledgeGraphService(neo4j_connection=connection)

    try:
        with connection.driver.session() as session:
            session.run(
                f"""
                CREATE (hub:Entity:MilvusKB:`{label}` {{kb_id: $kb_id, entity_id: 'hub', name: 'Seed-Hub',
                                                       normalized_name: 'seed-hub'}}),
                       (leaf:Entity:MilvusKB:`{label}` {{kb_id: $kb_id, entity_id: 'leaf', name: 'Seed-Leaf',
                                                        normalized_name: 'seed-leaf'}}),
                       (leaf_sat:Entity:MilvusKB:`{label}` {{kb_id: $kb_id, entity_id: 'leaf-sat', name: 'Leaf-Satellite'}}),
                       (leaf)-[:RELATION {{kb_id: $kb_id, chunk_id: 'c0'}}]->(leaf_sat)
                WITH hub, leaf
                UNWIND range(1, 150) AS idx
                CREATE (sat:Entity:MilvusKB:`{label}` {{kb_id: $kb_id, entity_id: 'hub-sat-' + toString(idx),
                                                       name: 'Hub-Satellite-' + toString(idx)}})
                CREATE (hub)-[:RELATION {{kb_id: $kb_id, chunk_id: 'c' + toString(idx)}}]->(sat)
                """,
                kb_id=kb_id,
            ).consume()

        result = service._query_nodes_sync(
            kb_id,
            label,
            "Seed",
            limit=15,
            max_depth=1,
            exclude_chunk=False,
        )

        names = [node["name"] for node in result["nodes"]]
        assert names[:2] == ["Seed-Hub", "Seed-Leaf"]
        assert "Leaf-Satellite" in names
        assert len(result["nodes"]) <= 15
    finally:
        _cleanup(connection.driver, label)


def test_seed_subgraph_excludes_cross_kb_interior_and_keeps_isolated_seed():
    kb_id = f"pytest_seed_subgraph_{uuid4().hex}"
    foreign_kb_id = f"pytest_foreign_kb_{uuid4().hex}"
    label = safe_neo4j_label(kb_id)
    foreign_label = safe_neo4j_label(foreign_kb_id)
    connection = get_shared_neo4j_connection()
    service = KnowledgeGraphService(neo4j_connection=connection)

    try:
        with connection.driver.session() as session:
            session.run(
                f"""
                CREATE (seed:Entity:MilvusKB:`{label}` {{kb_id: $kb_id, entity_id: 'seed', name: 'Seed A'}}),
                       (iso:Entity:MilvusKB:`{label}` {{kb_id: $kb_id, entity_id: 'iso', name: 'Iso A'}}),
                       (foreign:Entity:MilvusKB:`{foreign_label}` {{kb_id: $foreign_kb_id, entity_id: 'foreign', name: 'Foreign B'}}),
                       (target:Entity:MilvusKB:`{label}` {{kb_id: $kb_id, entity_id: 'target', name: 'Target A'}}),
                       (seed)-[:RELATION {{kb_id: $kb_id, chunk_id: 'c1'}}]->(foreign),
                       (foreign)-[:RELATION {{kb_id: $foreign_kb_id, chunk_id: 'c2'}}]->(target)
                """,
                kb_id=kb_id,
                foreign_kb_id=foreign_kb_id,
            ).consume()

        cypher = service._build_seed_subgraph_query(kb_id)
        result = service._query_seed_subgraph_sync(kb_id, cypher, ["seed", "iso"], max_nodes=10)

        names = {node["name"] for node in result["nodes"]}
        assert names == {"Seed A", "Iso A"}
    finally:
        _cleanup(connection.driver, label, foreign_label)
