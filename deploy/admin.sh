#!/bin/sh
# 主管理员命令行：在服务器上的项目目录里运行（程序要先启动）。
#
#   sh deploy/admin.sh create-super-admin <账号>     # 创建主管理员，密码在终端里输两次，不显示
#   sh deploy/admin.sh reset-super-admin-password    # 忘了主管理员密码时重置，原有登录全部失效
#
# 一定以 node 用户运行：用 root 运行可能让数据库文件变成 root 的，程序就写不进去了。
cd "$(dirname "$0")/.." || exit 1
exec docker compose exec --user node app ./node_modules/.bin/tsx src/cli.ts "$@"
