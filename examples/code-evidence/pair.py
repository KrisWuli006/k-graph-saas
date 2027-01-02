"""在本机并列检索知识库出处与 GitNexus 调用关系，不将源码发给知识库。"""

import argparse
import asyncio
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

SERVER = Path(__file__).resolve().parents[2] / "packages/dsh-plugin/lib/mcp.js"


async def read_tool(server, name, arguments):
    """各进程独立握手；不把工具错误当作成功结果。"""
    async with stdio_client(server) as (reader, writer), ClientSession(reader, writer) as client:
        await client.initialize()
        result = await client.call_tool(name, arguments)
        if result.isError:
            raise RuntimeError(f"{name} 调用失败，请检查服务版本、权限和索引")
        if result.structuredContent is not None:
            return result.structuredContent
        text = "\n".join(item.text for item in result.content if item.type == "text")
        if not text:
            raise RuntimeError(f"{name} 未返回内容")
        try:
            payload, _ = json.JSONDecoder().raw_decode(text.lstrip())
        except json.JSONDecodeError as exc:
            raise RuntimeError(f"{name} 返回了不可解析的 MCP 结果") from exc
        if isinstance(payload, dict) and payload.get("error"):
            raise RuntimeError(f"{name} 业务错误: {payload['error']}")
        return payload


async def main(args):
    """显式指定查询、仓库和符号；不根据同名实体推断业务归属。"""
    url = os.environ["KGRAPH_API_URL"].strip()
    parsed = urlsplit(url)
    if not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("KGRAPH_API_URL 必须是无凭据、无查询串的服务地址")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}):
        raise ValueError("非本机服务请使用 HTTPS")
    credential = os.getenv("KGRAPH_API_KEY", "").strip() or os.getenv("KGRAPH_TOKEN", "").strip()
    if not credential:
        raise ValueError("请设置 KGRAPH_API_KEY 或 KGRAPH_TOKEN")
    with TemporaryDirectory() as config:
        server = StdioServerParameters(
            command="node",
            args=[str(SERVER)],
            env={"KGRAPH_API_URL": url, "KGRAPH_API_KEY": credential, "DSH_HOME": config},
        )
        code = StdioServerParameters(command="gitnexus", args=["mcp"])
        async with asyncio.timeout(90):
            graph = await read_tool(server, "kgraph_dual_retrieve", {"kb_id": args.kb, "query": args.query})
            symbols = await read_tool(code, "context", {"repo": args.repo, "name": args.symbol, "include_content": False})
    print(json.dumps({"knowledge": graph, "code": symbols}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kb", required=True, help="可读的 Milvus 知识库 ID")
    parser.add_argument("--query", required=True, help="仅发送给 K-Graph 的业务查询")
    parser.add_argument("--repo", required=True, help="已建立索引的 GitNexus 仓库名")
    parser.add_argument("--symbol", required=True, help="仅在代码图查找的符号名")
    asyncio.run(main(parser.parse_args()))
