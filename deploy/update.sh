#!/bin/sh
# 在服务器上用新的发布包更新：sh deploy/update.sh <发布包路径>
#   比如 sh deploy/update.sh /root/hc-crm-20261127-1000.tar.gz
# 只覆盖代码；数据（data/ 目录）和设置（.env）不在包里，不会被动到。
set -e
pkg="${1:?用法：sh deploy/update.sh <发布包路径>}"
cd "$(dirname "$0")/.."
tar -xzf "$pkg"
docker compose up -d --build
docker compose ps
