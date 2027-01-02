"""Milvus 知识库图谱查询路由。"""

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import PlainTextResponse
from sqlalchemy.ext.asyncio import AsyncSession

from k_graph_saas.api.dependencies.auth import get_admin_user, get_current_user, get_db, get_required_user
from k_graph_saas.api.dependencies.knowledge import ensure_knowledge_base_permission, require_knowledge_base_read
from k_graph_saas.api.responses.knowledge import serialize_knowledge_base
from k_graph_saas.infrastructure.observability.logging import logger
from k_graph_saas.modules.identity.models import User
from k_graph_saas.modules.identity.permissions import ResourcePermission
from k_graph_saas.modules.knowledge.graphs.service import KnowledgeGraphService
from k_graph_saas.modules.knowledge.runtime import knowledge_base
from k_graph_saas.modules.knowledge.services import graph_evidence, graph_intelligence
from k_graph_saas.shared.errors import DomainError

graph = APIRouter(prefix="/graph", tags=["graph"])


@graph.get("/list")
async def get_graphs(current_user: User = Depends(get_admin_user)):
    """获取支持图谱能力的 Milvus 知识库列表"""
    try:
        knowledge_bases = await knowledge_base.get_knowledge_bases_by_uid(current_user.uid)
        graphs = []
        for kb in knowledge_bases:
            if kb.kb_type.lower() != "milvus":
                continue
            serialized = serialize_knowledge_base(kb)
            graphs.append(
                {
                    "id": kb.kb_id,
                    "name": kb.name,
                    "type": "milvus",
                    "description": kb.description,
                    "status": "已连接",
                    "created_at": serialized["created_at"],
                    "metadata": serialized,
                }
            )
        return {"success": True, "data": graphs}
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Failed to list graphs: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to list graphs: {str(e)}")


@graph.get("/subgraph")
async def get_subgraph(
    kb_id: str = Query(..., description="Milvus 知识库ID"),
    node_label: str = Query("*", description="节点标签或查询关键词"),
    max_depth: int = Query(2, description="最大深度", ge=1, le=5),
    max_nodes: int = Query(100, description="最大节点数", ge=1, le=1000),
    exclude_chunk: bool = Query(False, description="是否排除 Chunk 节点"),
    file_id: str | None = Query(None, min_length=1, description="限定单个文件"),
    current_user: User = Depends(require_knowledge_base_read),
):
    """查询 Milvus 知识库图谱子图"""
    try:
        logger.info(f"Querying subgraph - kb_id: {kb_id}, label: {node_label}")
        service = await _get_graph_service(kb_id)
        result_data = await service.query_nodes(
            keyword=node_label,
            max_depth=max_depth,
            max_nodes=max_nodes,
            exclude_chunk=exclude_chunk,
            file_id=file_id,
        )
        return {"success": True, "data": result_data}
    except (HTTPException, DomainError):
        raise
    except Exception as e:
        logger.exception(f"Failed to get subgraph: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to get subgraph: {str(e)}")


async def _graph_reader(kb_id: str, current_user: User = Depends(get_admin_user)) -> User:
    """只接受当前可读的本地知识库；其余连接器不提供图谱证据。"""
    kb = await ensure_knowledge_base_permission(kb_id, current_user, ResourcePermission.READ)
    if kb.kb_type.lower() != "milvus":
        raise HTTPException(status_code=404, detail="Graph API only supports Milvus knowledge bases")
    return current_user


@graph.get("/evidence")
async def get_graph_evidence(
    response: Response,
    kb_id: str = Query(..., min_length=1, max_length=80),
    kind: graph_evidence.RecordKind = Query(...),
    record_id: str = Query(..., min_length=1, max_length=128),
    file_id: str | None = Query(None, min_length=1, max_length=64),
    chunk_id: str | None = Query(None, min_length=1, max_length=128),
    cursor: str | None = Query(None, min_length=1, max_length=1536),
    limit: int = Query(5, ge=1, le=20),
    current_user: User = Depends(_graph_reader),
):
    """返回当前可见的实体或边的索引分块摘录与原文定位信息。"""
    response.headers["Cache-Control"] = "no-store"
    return await graph_evidence.list_sources(kb_id, kind, record_id, file_id=file_id, chunk_id=chunk_id, cursor=cursor, limit=limit)


@graph.post("/explain")
async def explain_graph_path(
    request: Request,
    response: Response,
    path: graph_evidence.GraphPath,
    kb_id: str = Query(..., min_length=1, max_length=80),
    current_user: User = Depends(_graph_reader),
    db: AsyncSession = Depends(get_db),
):
    """显式生成一次讲解；模型等待期间退出、账号失效或共享撤销时不交付结果。"""
    response.headers["Cache-Control"] = "no-store"
    uid = current_user.uid
    # 认证读取已结束；模型执行期间不占用连接，随后重新加载当前身份。
    await db.close()
    result = await graph_evidence.explain_path(kb_id, path, uid)
    latest = await get_current_user(request, request.headers.get("authorization"), db)
    reader = await get_admin_user(await get_required_user(latest))
    if reader.uid != uid:
        raise HTTPException(status_code=403, detail="当前用户已变化")
    await _graph_reader(kb_id, reader)
    return result


@graph.post("/path-report", response_class=PlainTextResponse)
async def download_graph_path(
    path: graph_evidence.GraphPath,
    kb_id: str = Query(..., min_length=1, max_length=80),
    current_user: User = Depends(_graph_reader),
):
    """导出当前可读的关系与索引分块摘录，不返回历史讲解或由浏览器提供的片段。"""
    return PlainTextResponse(
        await graph_evidence.path_report(kb_id, path),
        media_type="text/markdown",
        headers={"Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="graph-evidence.md"'},
    )


@graph.post("/story-report", response_class=PlainTextResponse)
async def download_graph_story(
    path: graph_evidence.GraphPath,
    kb_id: str = Query(..., min_length=1, max_length=80),
    current_user: User = Depends(_graph_reader),
):
    """导出自包含、离线可交互的 Archify 风格路径证据故事 HTML 报告。"""
    return PlainTextResponse(
        await graph_evidence.story_report(kb_id, path),
        media_type="text/html; charset=utf-8",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": 'attachment; filename="graph-story.html"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@graph.get("/insights")
async def get_graph_insights(
    response: Response,
    kb_id: str = Query(..., min_length=1, max_length=80),
    current_user: User = Depends(_graph_reader),
):
    """返回社区划分、PageRank 枢纽、跨社区桥梁实体与图谱健康度诊断。"""
    response.headers["Cache-Control"] = "no-store"
    return await graph_intelligence.get_insights(kb_id)


@graph.post("/dual-retrieve")
async def dual_retrieve_graph(
    request: Request,
    response: Response,
    body: graph_intelligence.DualRetrieveRequest,
    kb_id: str = Query(..., min_length=1, max_length=80),
    current_user: User = Depends(_graph_reader),
    db: AsyncSession = Depends(get_db),
):
    """检索当前图谱或历史快照；显式使用文档检索后重新验证身份和权限。"""
    response.headers["Cache-Control"] = "no-store"
    uid = current_user.uid
    await db.close()
    result = await graph_intelligence.dual_retrieve(kb_id, body, uid=uid)
    if body.evidence_top_k:
        latest = await get_current_user(request, request.headers.get("authorization"), db)
        reader = await get_admin_user(await get_required_user(latest))
        if reader.uid != uid:
            raise HTTPException(status_code=403, detail="当前用户已变化")
        await _graph_reader(kb_id, reader)
    return result


@graph.get("/labels")
async def get_graph_labels(
    kb_id: str = Query(..., description="Milvus 知识库ID"),
    current_user: User = Depends(require_knowledge_base_read),
):
    """获取 Milvus 知识库图谱的所有标签"""
    try:
        service = await _get_graph_service(kb_id)
        labels = await service.get_labels()
        return {"success": True, "data": {"labels": labels}}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to get labels: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to get labels: {str(e)}")


@graph.get("/stats")
async def get_graph_stats(
    kb_id: str = Query(..., description="Milvus 知识库ID"),
    current_user: User = Depends(require_knowledge_base_read),
):
    """获取 Milvus 知识库图谱统计信息"""
    try:
        service = await _get_graph_service(kb_id)
        stats_data = await service.get_stats()
        return {"success": True, "data": stats_data}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to get stats: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to get stats: {str(e)}") from e


async def _get_graph_service(kb_id: str) -> KnowledgeGraphService:
    """加载 Milvus 知识库的图谱服务；类型不符按不存在处理。"""
    kb_info = await knowledge_base.get_knowledge_base_info(kb_id)
    if not kb_info:
        raise HTTPException(status_code=404, detail="Knowledge base not found")

    kb_type = kb_info.kb_type.lower()
    if kb_type != "milvus":
        raise HTTPException(status_code=404, detail="Graph API only supports Milvus knowledge bases")

    return KnowledgeGraphService(kb_id=kb_id)
