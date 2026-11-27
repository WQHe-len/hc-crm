# 桦澄CRM 的镜像：后台程序 + 打包好的网页，一个容器、一个端口（8787）。
# 数据（数据库和每两周一次的自动备份）放在容器里的 /data，由 docker-compose.yml 挂到服务器上项目目录的 ./data。
# 构建和启动都用 docker compose，见 docs/部署与运维手册.md。

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------- 第一步：装依赖、打包网页 ----------
FROM ${NODE_IMAGE} AS build
# 国内服务器上构建时换成国内镜像会快很多（docker-compose.yml 里默认就是 npmmirror）
ARG NPM_REGISTRY=https://registry.npmjs.org
ARG APT_MIRROR=
# better-sqlite3 下载不到预编译文件时要现场编译，所以装上编译工具（只在这一步用，最终镜像里没有）
RUN if [ -n "$APT_MIRROR" ]; then sed -i "s#http://deb.debian.org#$APT_MIRROR#g" /etc/apt/sources.list.d/debian.sources; fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@10.33.0 --registry="$NPM_REGISTRY"
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm config set registry "$NPM_REGISTRY" \
 && pnpm install --frozen-lockfile --filter "@hc/server..." --filter "@hc/web..."
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web
RUN pnpm --filter @hc/web exec vite build

# ---------- 第二步：运行用的镜像（不带编译工具） ----------
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    PORT=8787 \
    DB_PATH=/data/app.db \
    BACKUP_DIR=/data/backups \
    WEB_DIST=/app/apps/web/dist \
    TZ=Asia/Shanghai
COPY --from=build /app /app
COPY deploy/entrypoint.sh /usr/local/bin/hc-entrypoint
RUN chmod +x /usr/local/bin/hc-entrypoint && mkdir -p /data
WORKDIR /app/apps/server
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["hc-entrypoint"]
CMD ["./node_modules/.bin/tsx", "src/index.ts"]
