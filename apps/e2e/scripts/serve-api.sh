#!/bin/sh
# 端到端测试专用的服务：和正式环境一样，由后端直接提供打包好的网页（一个程序、一个端口）。
# 每次运行都换一个全新的空库（apps/e2e/.tmp/e2e.db），和开发库、正式库都无关。
# 和正式交付一样，主管理员用命令行创建；其余账号由测试里的“准备账号”一步通过接口建。
set -e
cd "$(dirname "$0")/.."
rm -rf .tmp
mkdir -p .tmp
(cd ../web && ./node_modules/.bin/vite build --outDir ../e2e/.web --emptyOutDir --logLevel warn)
export NODE_ENV=test
export DB_PATH="$PWD/.tmp/e2e.db"
export WEB_DIST="$PWD/.web"
export PORT="${E2E_PORT:?}"
cd ../server
HC_PASSWORD="${E2E_ADMIN_PASSWORD:?}" ./node_modules/.bin/tsx src/cli.ts create-super-admin "${E2E_ADMIN_USERNAME:?}"
exec ./node_modules/.bin/tsx src/index.ts
