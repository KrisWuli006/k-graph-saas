"""使用真实 HTTP、认证依赖与 PostgreSQL 验收图谱证据；只替换模型供应商。"""

import json
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from k_graph_saas.api.errors import domain_error_handler
from k_graph_saas.api.routers.knowledge.graphs import graph
from k_graph_saas.infrastructure.postgres.manager import pg_manager
from k_graph_saas.migrations.schema import create_business_tables, create_knowledge_tables
from k_graph_saas.modules import models
from k_graph_saas.modules.identity.models import Department, User
from k_graph_saas.modules.identity.repositories.login_sessions import LoginSessionRepository
from k_graph_saas.modules.identity.security import AuthUtils
from k_graph_saas.modules.knowledge.models import KnowledgeBase, KnowledgeChunk, KnowledgeFile, KnowledgeGraphEntityMention
from k_graph_saas.modules.knowledge.repositories.graphs import KnowledgeGraphRepository
from k_graph_saas.modules.knowledge.research_models import ResearchFrame
from k_graph_saas.modules.knowledge.runtime import knowledge_base
from k_graph_saas.modules.knowledge.services import graph_evidence
from k_graph_saas.shared.datetime import utc_now
from k_graph_saas.shared.errors import DomainError
from test.integration.support.module_audit import serve_http
from test.integration.support.postgres_schema import create_isolated_manager, drop_isolated_schema

pytestmark = [pytest.mark.asyncio, pytest.mark.integration, pytest.mark.self_managed_resources]

PATH = {"steps": [{"triple_id": "ab", "chunk_id": "a1"}, {"triple_id": "cb", "chunk_id": "b2", "reverse": True}]}
NOTES = {"summary": "两步讲解", "steps": [{"index": 1, "text": "第一段"}, {"index": 2, "text": "第二段"}]}
SCOPE = {"version": 2, "read_scope": {"access_level": "user", "user_uids": ["reader"]}, "manage_scope": None}


@pytest.fixture()
async def lab(monkeypatch):
    """只让 reader 管理员有阅读权限，所有请求均经过真实认证与共享范围检查。"""
    schema, admin, engine, manager = await create_isolated_manager("pytest_graph_evidence")
    manager.AsyncSession = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(pg_manager, "get_async_session_context", manager.get_async_session_context)
    monkeypatch.setattr(graph_evidence, "system_options", SimpleNamespace(get=AsyncMock(return_value={"default_model": "local:test"})))
    call = AsyncMock(return_value=SimpleNamespace(content=json.dumps(NOTES)))
    monkeypatch.setattr(models, "select_model", Mock(return_value=SimpleNamespace(call=call)))
    try:
        await create_business_tables(manager)
        await create_knowledge_tables(manager)
        async with manager.get_async_session_context() as db:
            department = Department(name="图谱测试")
            db.add(department)
            await db.flush()
            users = [
                User(uid=uid, username=uid, role=role, department_id=department.id, password_hash="fixture")
                for uid, role in (("reader", "admin"), ("other", "admin"), ("member", "user"))
            ]
            db.add_all(users)
            await db.flush()
            tokens = {user.uid: AuthUtils.create_access_token({"sub": str(user.id), "auth_method": "password"}) for user in users}

        await _seed(manager)
        app = FastAPI()
        app.add_exception_handler(DomainError, domain_error_handler)
        app.include_router(graph, prefix="/api")
        async with serve_http(app) as client:
            client.headers["Authorization"] = "Bearer " + tokens["reader"]
            yield SimpleNamespace(client=client, manager=manager, call=call, tokens=tokens)
    finally:
        await drop_isolated_schema(schema, admin, engine)


async def test_sources_are_scoped_ordered_and_precise(lab):
    """共享关系不能串文件；错误代次、软删除、未完成结构、目录及其他库均不返回。"""
    endpoint = "/api/graph/evidence"
    params = {"kb_id": "one", "kind": "entity", "record_id": "a"}
    first = await lab.client.get(endpoint, params={**params, "limit": 1})
    assert first.status_code == 200 and first.headers["cache-control"] == "no-store"
    cursor = first.json()["next_cursor"]
    assert json.loads(cursor) == {"file_id": "a", "chunk_index": 0, "chunk_id": "a1"}
    assert first.json() == {
        "items": [
            {
                "chunk_id": "a1",
                "file_id": "a",
                "filename": "采购单.md",
                "chunk_index": 0,
                "generation": 2,
                "start_line": 7,
                "end_line": 7,
                "excerpt": "甲交给乙。",
                "truncated": False,
            }
        ],
        "next_cursor": cursor,
    }
    next_page = (await lab.client.get(endpoint, params={**params, "cursor": cursor})).json()
    assert next_page["next_cursor"] is None
    assert [r["chunk_id"] for r in next_page["items"]] == ["b1"]
    assert next_page["items"][0]["excerpt"] == "文" * 1200 and next_page["items"][0]["truncated"]
    triple = {"kb_id": "one", "kind": "triple", "record_id": "ab", "chunk_id": "a1"}
    assert (await lab.client.get(endpoint, params=triple)).json()["items"] == first.json()["items"]
    for filters in (
        {**triple, "file_id": "b"},
        {**triple, "chunk_id": "b2"},
        {**triple, "kb_id": "two"},
        {**params, "file_id": "missing"},
        {**params, "kb_id": "two"},
    ):
        assert (await lab.client.get(endpoint, params=filters)).json() == {"items": [], "next_cursor": None}
    for chunk in ("old", "hidden", "pending", "folder", "missing", "a1"):
        result = await lab.client.get(endpoint, params={"kb_id": "one", "kind": "chunk", "record_id": chunk})
        assert result.status_code == 200
        assert result.json()["items"] == (first.json()["items"] if chunk == "a1" else [])
    for values in ({"limit": 21}, {"cursor": "invalid"}, {"kind": "chunk", "chunk_id": "x"}, {"record_id": "x" * 65}, {"kind": "raw"}):
        assert (await lab.client.get(endpoint, params={**params, **values})).status_code == 422
    lab.call.assert_not_awaited()


async def test_source_cursor_survives_disappearing_page_and_mentions_are_exact(lab):
    """翻页前删除具体提及不应漏掉下一份文件；分块仍可见不等于旧提及仍在。"""
    endpoint = "/api/graph/evidence"
    params = {"kb_id": "one", "kind": "entity", "record_id": "a"}
    first = (await lab.client.get(endpoint, params={**params, "limit": 1})).json()
    assert first["items"][0]["chunk_id"] == "a1"
    exact = {**params, "chunk_id": "a1"}
    assert (await lab.client.get(endpoint, params=exact)).json()["items"] == first["items"]
    async with lab.manager.get_async_session_context() as db:
        await db.execute(
            delete(KnowledgeGraphEntityMention).where(
                KnowledgeGraphEntityMention.entity_id == "a", KnowledgeGraphEntityMention.chunk_id == "a1"
            )
        )
    assert not (await lab.client.get(endpoint, params=exact)).json()["items"]
    chunk = await lab.client.get(endpoint, params={"kb_id": "one", "kind": "chunk", "record_id": "a1"})
    assert chunk.json()["items"] == first["items"]
    result = await lab.client.get(endpoint, params={**params, "cursor": first["next_cursor"]})
    assert [item["chunk_id"] for item in result.json()["items"]] == ["b1"]
    assert result.json()["next_cursor"] is None


async def test_report_and_explanation_bind_each_selected_edge(lab):
    """反向查找不颠倒关系；导出只含刚查到的原文，切换文件不会绕回全库。"""
    report = await lab.client.post("/api/graph/path-report?kb_id=one", json=PATH)
    assert report.status_code == 200
    assert report.headers["cache-control"] == "no-store"
    assert report.headers["content-type"].startswith("text/markdown")
    assert "attachment" in report.headers["content-disposition"]
    assert "索引分块摘录：甲交给乙。" in report.text and "原文：" not in report.text
    assert "采购单.md · 第 7 行 · 版本 2" in report.text
    assert "逆向阅读" in report.text and "丙 → 交付 → 乙" in report.text
    assert report.text.index("甲交给乙。") < report.text.index("丙交给乙。")
    assert "\n    # 文档内容" in report.text and "\n# 文档内容" not in report.text
    assert "文文文" not in report.text and "两步讲解" not in report.text
    story = await lab.client.post("/api/graph/story-report?kb_id=one", json=PATH)
    assert story.status_code == 200 and story.headers["content-type"].startswith("text/html")
    assert story.headers["cache-control"] == "no-store" and "attachment" in story.headers["content-disposition"]
    assert "采购单.md" in story.text and "丙交给乙" in story.text and '"reverse": true' in story.text
    assert "文文文" not in story.text and '"generation": 2' in story.text and "打印 / 导出 PDF" in story.text
    for route in ("explain", "path-report", "story-report"):
        url = f"/api/graph/{route}?kb_id=one"
        for body in ({**PATH, "file_id": "a"}, {"steps": [{"triple_id": "ab", "chunk_id": "old"}]}):
            assert (await lab.client.post(url, json=body)).status_code == 409
        assert (await lab.client.post(url, json={**PATH, "excerpt": "替换"})).status_code == 422
        assert (await lab.client.post(url, json={"steps": PATH["steps"][:1] * 2})).status_code == 422
    lab.call.assert_not_awaited()
    response = await lab.client.post("/api/graph/explain?kb_id=one", json=PATH)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "summary": "两步讲解",
        "steps": [
            {"index": 1, "text": "第一段", "triple_id": "ab", "chunk_id": "a1", "generation": 2},
            {"index": 2, "text": "第二段", "triple_id": "cb", "chunk_id": "b2", "generation": 1},
        ],
    }
    assert "文文文" not in lab.call.await_args.args[0][1]["content"]


async def test_read_permission_and_kb_kind_protect_all_three_routes(lab):
    """普通用户、未共享管理员、匿名请求与外部连接器均不可读取。"""
    for method, suffix, kwargs in (
        ("GET", "evidence", {"params": {"kind": "entity", "record_id": "a"}}),
        ("POST", "path-report", {"json": PATH}),
        ("POST", "story-report", {"json": PATH}),
        ("POST", "explain", {"json": PATH}),
    ):
        for actor, kb, expected in (
            ("other", "one", 403),
            ("member", "one", 403),
            (None, "one", 401),
            ("reader", "external", 404),
            ("reader", "deleted", 404),
        ):
            lab.client.headers.pop("Authorization", None)
            if actor:
                lab.client.headers["Authorization"] = "Bearer " + lab.tokens[actor]
            params = {"kb_id": kb, **kwargs.get("params", {})}
            response = await lab.client.request(method, "/api/graph/" + suffix, params=params, json=kwargs.get("json"))
            assert response.status_code == expected
            assert "甲交给乙" not in response.text
    lab.call.assert_not_awaited()


@pytest.mark.parametrize(("change", "expected"), [("generation", 409), ("sharing", 403), ("role", 403), ("logout", 401)])
async def test_no_outdated_answer_after_model_wait(lab, change, expected):
    """用另一个已提交事务改变文件、授权或登录状态，长请求必须丢弃旧结论。"""

    async def during_call(_messages):
        async with lab.manager.get_async_session_context() as db:
            if change == "generation":
                await db.execute(update(KnowledgeFile).where(KnowledgeFile.file_id == "a").values(active_generation=1))
            elif change == "sharing":
                await db.execute(
                    update(KnowledgeBase).where(KnowledgeBase.kb_id == "one").values(share_config={**SCOPE, "read_scope": None})
                )
            elif change == "role":
                await db.execute(update(User).where(User.uid == "reader").values(role="user"))
            else:
                await LoginSessionRepository(db).revoke_token(lab.tokens["reader"], utc_now() + timedelta(hours=1))
        return SimpleNamespace(content=json.dumps(NOTES))

    lab.call.side_effect = during_call
    response = await lab.client.post("/api/graph/explain?kb_id=one", json=PATH)
    lab.call.assert_awaited_once()
    assert response.status_code == expected
    assert "两步讲解" not in response.text


async def _seed(manager):
    """跨文件重复提及同一关系；故意保留不再展示的历史提及。"""
    async with manager.get_async_session_context() as db:
        for kb in ("one", "two", "external", "deleted"):
            db.add(
                KnowledgeBase(
                    kb_id=kb,
                    name=kb,
                    kb_type="notion" if kb == "external" else "milvus",
                    additional_params={"notion_data_source_id": "sample", "notion_token": "fixture"} if kb == "external" else {},
                    share_config=SCOPE,
                    deleted_at=utc_now() if kb == "deleted" else None,
                )
            )
        await db.flush()
        for fid, name in (("a", "采购单.md"), ("b", "复核单.md"), ("gone", "删除.md"), ("dir", "目录")):
            db.add(
                KnowledgeFile(
                    kb_id="one",
                    file_id=fid,
                    filename=name,
                    status="indexed",
                    is_folder=fid == "dir",
                    active_generation=2 if fid == "a" else 1,
                    deleted_at=utc_now() if fid == "gone" else None,
                )
            )
        await db.flush()
        chunks = [
            ("a1", "a", 2, "甲交给乙。"),
            ("b1", "b", 1, "文" * 1201),
            ("b2", "b", 1, "丙交给乙。\n# 文档内容"),
            ("old", "a", 1, "旧版"),
            ("hidden", "gone", 1, "软删除"),
            ("pending", "a", 2, "未就绪"),
            ("folder", "dir", 1, "非文件"),
        ]
        for index, (cid, fid, generation, content) in enumerate(chunks):
            db.add(
                KnowledgeChunk(
                    kb_id="one",
                    file_id=fid,
                    chunk_id=cid,
                    chunk_index=index,
                    content=content,
                    start_line=7,
                    end_line=7,
                    generation=generation,
                    graph_structure_indexed=cid != "pending",
                )
            )

    for cid, fid, _, _ in chunks:
        source, name = ("c", "丙") if cid == "b2" else ("a", "甲")
        entities = [
            {"kb_id": "one", "entity_id": key, "label": "实体", "name": text, "normalized_name": text}
            for key, text in ((source, name), ("b", "乙"))
        ]
        triple = {
            "kb_id": "one",
            "triple_id": source + "b",
            "source_entity_id": source,
            "target_entity_id": "b",
            "relation_type": "交付",
            "content": name + " → 交付 → 乙",
            "text": "抽取结果不是原文",
            "extractor_type": "llm",
        }
        await KnowledgeGraphRepository().upsert_chunk_graph(kb_id="one", file_id=fid, chunk_id=cid, entities=entities, triples=[triple])


async def test_dual_prioritizes_late_hit_and_binds_current_sources(lab, monkeypatch):
    """图谱默认不调用模型；目标、邻接点和关系均位于原始截断线之后。"""
    query = AsyncMock(side_effect=AssertionError("图谱查询不应自动调用嵌入或重排"))
    monkeypatch.setattr(knowledge_base, "aquery", query)
    entities = [{"entity_id": f"0{i:04}", "name": f"路人{i:04}"} for i in range(520)]
    entities.extend([{"entity_id": "zz1", "name": "潮汐索引"}, {"entity_id": "zz2", "name": "白鹭物流"}])
    for entity in entities:
        entity.update(kb_id="one", label="实体", normalized_name=entity["name"])
    triple = {
        "kb_id": "one",
        "source_entity_id": "zz1",
        "target_entity_id": "zz2",
        "relation_type": "供应",
        "triple_id": "zz",
        "content": "潮汐索引 → 供应 → 白鹭物流",
        "text": "供应",
        "extractor_type": "llm",
    }
    await KnowledgeGraphRepository().upsert_chunk_graph(kb_id="one", file_id="b", chunk_id="b1", entities=entities, triples=[triple])
    url = "/api/graph/dual-retrieve?kb_id=one"
    response = await lab.client.post(url, json={"query": "潮汐索引"})
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    data = response.json()
    assert data["fused_entities"][0]["id"] == "zz1"
    assert data["limited"] and data["evidence"] == []
    assert [(t["id"], t["source"]["chunk_id"]) for t in data["local_triples"]] == [("zz", "b1")]
    assert data["local_triples"][0]["source"]["generation"] == 1
    assert "复核单.md" in data["fused_context_markdown"]
    assert (await lab.client.post(url, json={"query": "供应"})).json()["local_triples"][0]["id"] == "zz"
    assert (await lab.client.post(url, json={"query": "月球基地"})).json()["fused_entities"] == []
    query.assert_not_awaited()


async def test_dual_document_seeds_and_revoked_access(lab, monkeypatch):
    """文档按检索顺序回查；拒绝过期、跨文件和无权限来源，召回不能伪造摘录。"""
    url = "/api/graph/dual-retrieve?kb_id=one"
    payload = {"query": "替代称谓", "evidence_top_k": 5}
    hits = [
        {"metadata": {"chunk_id": cid, "file_id": fid, "generation": gen}, "content": "不可信内容", "score": 0.5, "score_type": "hybrid"}
        for cid, fid, gen in [("old", "a", 1), ("a1", "b", 2), ("hidden", "gone", 1), ("b2", "b", 1), ("a1", "a", 1)]
    ]
    query = AsyncMock(return_value=hits)
    monkeypatch.setattr(knowledge_base, "aquery", query)
    forbidden = {"Authorization": "Bearer " + lab.tokens["other"]}
    assert (await lab.client.post(url, headers=forbidden, json=payload)).status_code == 403
    query.assert_not_awaited()
    response = await lab.client.post(url, json=payload)
    assert response.status_code == 200, response.text
    data = response.json()
    assert [item["chunk_id"] for item in data["evidence"]] == ["b2"]
    assert data["evidence"][0]["excerpt"].startswith("丙交给乙")
    assert "不可信内容" not in response.text
    assert "c" in {item["id"] for item in data["local_entities"]}
    query.assert_awaited_once_with("替代称谓", "one", final_top_k=5)

    async def revoke(*args, **kwargs):
        async with lab.manager.get_async_session_context() as db:
            await db.execute(update(KnowledgeBase).where(KnowledgeBase.kb_id == "one").values(share_config=None))
        return hits

    query.side_effect = revoke
    assert (await lab.client.post(url, json=payload)).status_code == 403


async def test_dual_as_of_never_falls_forward_or_uses_current_evidence(lab, monkeypatch):
    """早于第一帧应失败；时间相同选较大的帧 ID；历史不能调用当前知识库。"""
    query = AsyncMock(side_effect=AssertionError("不能以当前证据补历史"))
    monkeypatch.setattr(knowledge_base, "aquery", query)
    when = utc_now()
    async with lab.manager.get_async_session_context() as db:
        for i, (kb_id, name, delta) in enumerate([("one", "旧档", 0), ("one", "历史档案", 0), ("one", "未来", 1), ("two", "其他库", 0)], 1):
            db.add(
                ResearchFrame(
                    id=i,
                    kb_id=kb_id,
                    title=name,
                    digest=str(i),
                    captured_at=when + timedelta(days=delta),
                    graph={"nodes": [{"id": "a", "name": name}], "edges": []},
                    node_count=1,
                    edge_count=0,
                )
            )
    url = "/api/graph/dual-retrieve?kb_id=one"
    payload = {"query": "历史档案", "as_of": when.isoformat()}
    response = await lab.client.post(url, json=payload)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["snapshot"]["id"] == 2 and data["evidence"] == []
    assert data["fused_entities"][0]["name"] == "历史档案"
    assert "历史快照" in data["fused_context_markdown"]
    too_early = {**payload, "as_of": (when - timedelta(seconds=1)).isoformat()}
    assert (await lab.client.post(url, json=too_early)).status_code == 404
    for invalid in ({"as_of": "2026-01-01"}, {"as_of": 1234}, {"evidence_top_k": 1}, {"evidence_top_k": 21}):
        assert (await lab.client.post(url, json={**payload, **invalid})).status_code == 422
    query.assert_not_awaited()
