#!/bin/sh
# 容器启动时先把数据目录交给 node 用户，再以 node 用户运行程序：服务本身不用 root 身份跑。
set -e
mkdir -p "${BACKUP_DIR:-/data/backups}"
chown -R node:node /data
exec setpriv --reuid=node --regid=node --init-groups "$@"
