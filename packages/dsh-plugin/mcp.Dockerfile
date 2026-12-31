FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
LABEL org.opencontainers.image.title="k-graph-saas MCP" \
      org.opencontainers.image.description="Knowledge graph and research tools over MCP stdio" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app
COPY LICENSE ./
COPY packages/dsh-plugin/package.json ./
COPY packages/dsh-plugin/src/mcp/stdio-server.js ./src/mcp/
COPY packages/dsh-plugin/src/host/client.js packages/dsh-plugin/src/host/config-store.js packages/dsh-plugin/src/host/tools.js ./src/host/
COPY packages/dsh-plugin/src/shared/graph-math.js ./src/shared/
USER node
ENTRYPOINT ["node", "src/mcp/stdio-server.js"]
