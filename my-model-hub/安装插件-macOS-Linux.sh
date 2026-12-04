#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js。请先安装 Node.js 22.19 或更新版本：https://nodejs.org/"
  echo "DSH 桌面版用户也可以直接在插件管理器中选择当前文件夹。"
  exit 1
fi
node scripts/install.mjs --profile web
