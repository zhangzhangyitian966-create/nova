#!/usr/bin/env bash
# 我的模型中心 · 一键安装（macOS / Linux）
# 用法：双击运行，或在终端执行 bash 安装插件-macOS-Linux.sh
set -e
cd "$(dirname "$0")"
echo "======================================"
echo "  我的模型中心 · 安装到 DSH"
echo "======================================"
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "没有检测到 Node.js。请先安装 Node.js 22.19 或更高版本：https://nodejs.org/"
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
NODE_MINOR=$(node -p "process.versions.node.split('.')[1]")
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 19 ]; }; then
  echo "Node.js 版本偏低（当前 $(node -v)），请升级到 22.19 或更高版本。"
  exit 1
fi

node scripts/install.mjs
