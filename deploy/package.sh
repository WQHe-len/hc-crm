#!/bin/sh
# 在这台 Mac 上打一个发布包，上传到服务器用：sh deploy/package.sh
# 包里是全部代码（包括还没提交的改动），不含数据库、.env、node_modules 这些不进仓库的东西。
set -e
cd "$(dirname "$0")/.."
mkdir -p release
name="hc-crm-$(date +%Y%m%d-%H%M).tar.gz"
# 打包时不带 macOS 的扩展属性，否则服务器上解压会冒出一堆 “Ignoring unknown extended header keyword” 提示
git -c core.quotePath=false ls-files -co --exclude-standard | while IFS= read -r f; do
  [ -f "$f" ] && printf '%s\0' "$f"
done | COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata --null -czf "release/$name" -T -
echo "发布包：release/$name（$(du -h "release/$name" | cut -f1)）"
