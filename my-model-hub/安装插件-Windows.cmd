@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 没有检测到 Node.js。请先安装 Node.js 22.19 或更高版本：https://nodejs.org/
  pause
  exit /b 1
)
node scripts\install.mjs
pause
