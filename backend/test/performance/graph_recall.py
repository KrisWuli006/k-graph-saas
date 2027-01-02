"""在独立 PostgreSQL Schema 中复算截断前后的实体命中，不调用外部模型。"""

import argparse
import asyncio
import json
from time import perf_counter

from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from k_graph_saas.infrastructure.postgres.models import load_models
from k_graph_saas.migrations.schema import create_knowledge_tables
from k_graph_saas.modules.knowledge.services import graph_intelligence as graph
from test.integration.support.postgres_schema import create_isolated_manager, drop_isolated_schema


async def run(count: int) -> None:
    """固定向量与模型为关闭状态，只测 PostgreSQL 投影和双层排序。"""
    load_models()
    schema, admin, engine, manager = await create_isolated_manager("bench_dual")
    manager.AsyncSession = async_sessionmaker(engine, expire_on_commit=False)
    previous = graph.pg_manager
    try:
        await create_knowledge_tables(manager)
        async with engine.begin() as db:
            await db.execute(text("INSERT INTO knowledge_bases (kb_id,name,kb_type) VALUES ('bench','bench','milvus')"))
            await db.execute(
                text(
                    "INSERT INTO knowledge_files (file_id,kb_id,filename,active_generation,is_folder) "
                    "VALUES ('list','bench','list.md',1,false)"
                )
            )
            await db.execute(
                text("""
                INSERT INTO knowledge_chunks
                    (chunk_id,file_id,kb_id,chunk_index,generation,content,graph_structure_indexed,graph_indexed,graph_extraction_details)
                SELECT 'c'||i, 'list','bench',i,1,'站点清单',true,false,'{}'
                FROM generate_series(0, :n) AS i
            """),
                {"n": (count - 1) // 50},
            )
            await db.execute(
                text("""
                INSERT INTO knowledge_graph_entities
                    (entity_id,kb_id,normalized_name,label,name,vector_status,vector_attempt_count)
                SELECT id,'bench','站点'||id,'站点','站点'||id,'pending',0
                FROM (SELECT lpad(i::text, 8, '0') AS id FROM generate_series(1, :n) AS i) AS names
            """),
                {"n": count},
            )
            await db.execute(
                text("""
                INSERT INTO knowledge_graph_entity_mentions(entity_id,kb_id,file_id,chunk_id)
                SELECT lpad(i::text,8,'0'),'bench','list','c'||((i-1)/50) FROM generate_series(1, :n) AS i
            """),
                {"n": count},
            )
            for table in ("knowledge_chunks", "knowledge_graph_entities", "knowledge_graph_entity_mentions"):
                await db.execute(text(f"ANALYZE {table}"))
        graph.pg_manager = manager
        for value in sorted({1, 500, 501, count // 2, count}):
            name = f"站点{value:08d}"
            start = perf_counter()
            response = await graph.dual_retrieve("bench", graph.DualRetrieveRequest(query=name))
            elapsed = perf_counter() - start
            top = next((item["name"] for item in response["fused_entities"]), None)
            print(
                json.dumps(
                    {"size": count, "query": name, "top1": top, "hit": top == name, "ms": round(elapsed * 1000)}, ensure_ascii=False
                ),
                flush=True,
            )
    finally:
        graph.pg_manager = previous
        await drop_isolated_schema(schema, admin, engine)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--entities", type=int, default=5000)
    args = parser.parse_args()
    if not 501 <= args.entities <= 1_000_000:
        parser.error("--entities 范围为 501 到 1000000")
    asyncio.run(run(args.entities))
