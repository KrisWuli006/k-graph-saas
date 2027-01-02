# 同时查业务证据和本机代码

例如，业务文档里提到“潮汐索引”，你还想知道哪段代码调用了 `compute_dual_retrieve`。脚本把这两个问题分开发给两个 MCP 服务，不会因为名字相似就把它们连成一条已证实的关系。

## 准备

- 从 K-Graph 仓库根目录运行。需要 Node.js 22+、Python 3.12 或 3.13、uv，以及能访问目标库图谱的管理员身份。使用此次源码中的 MCP 入口和对应后端。
- 单独安装 [GitNexus](https://github.com/abhigyanpatwari/GitNexus)，将 `gitnexus` 放在 PATH 上。示例测试版本为 1.6.12，使用其 [PolyForm Noncommercial 许可](https://github.com/abhigyanpatwari/GitNexus/blob/main/LICENSE)。它不是 K-Graph 运行依赖。
- 在需要查询的本机仓库执行 `gitnexus analyze --index-only`，用 `gitnexus list` 确认索引名称。索引过旧时先更新。

## 运行

在本机为本次进程配置 `KGRAPH_API_KEY` 或 `KGRAPH_TOKEN`，不要把凭据写进命令文件。把示例中的 `KB_ID`、查询词、索引名和函数名换成自己的值。

```sh
export KGRAPH_API_URL=http://127.0.0.1:5050
uv run --project backend --frozen python examples/code-evidence/pair.py \
  --kb KB_ID --query "潮汐索引" \
  --repo k-graph-saas --symbol compute_dual_retrieve
```

输出为 JSON。`knowledge.local_triples[].source` 是关系出处；`knowledge.limited` 为真时只看到了部分图谱。`code` 保留 GitNexus 的符号位置、调用信息或同名候选，格式由 GitNexus 决定。查不到符号时核对索引名、更新时间和语言支持。

脚本先查知识库，再查 GitNexus 的 `context`。业务问题和知识库凭据只传给 K-Graph；仓库名和符号名只传给 GitNexus，不请求源码正文。脚本不启用文档模型召回。两者任一工具报错时命令失败，不输出合并结果。
