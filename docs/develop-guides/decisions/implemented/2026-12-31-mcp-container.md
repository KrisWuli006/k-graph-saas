# 通过 GitHub Packages 分发图谱 MCP 服务

状态：implemented
类型：feature
Owner：.github/workflows/publish-mcp.yml

## 问题

使用容器的 MCP 客户端需要能直接拉取的 stdio 服务。CLI 的 npm 包和 Pages 文档都不能作为该进程运行。

## 决策

### 实现方案

维护者在主分支手动运行 Publish MCP container。工作流执行插件测试，构建本机架构镜像，并通过只读、断网的容器验证初始化、工具发现和错误响应。验证成功才登录 GHCR 并构建 Linux amd64 和 arm64 镜像。发布使用工作流临时身份，镜像带有源码、提交和版本标签。

镜像从现有 MCP 入口直接运行，复制所需源码和许可证，不安装插件开发依赖。业务 API 地址和凭据由客户端在运行时传入，不进入构建上下文的复制清单。

## 替代方案

保留 Node 本地入口，但它要求用户自行准备运行时。整套应用容器不提供独立的 stdio 入口。CLI 的 npm 发布流程不拥有这个包。

## 后果

镜像版本跟随插件，与应用版本、GitHub Release 和 Pages 部署分开。首次发布后维护者须确认包可见性并从未登录的环境拉取。修改服务或基础镜像时，发布前应更新插件及握手版本。候选镜像只验证协议，不验证后端可用性。

## 验证

仓库根目录运行 `node --test packages/dsh-plugin/tests/*.test.mjs`、`docker build -f packages/dsh-plugin/mcp.Dockerfile -t mcp:check .` 和 `node packages/dsh-plugin/scripts/check-image.mjs mcp:check`。脚本要求握手版本与包一致、工具清单包含 13 个不同工具、初始化通知无响应，未知方法返回 -32601。发布后检查多架构清单，并从公开镜像再次执行该脚本。
