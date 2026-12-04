@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ======================================
echo   我的模型中心 · 安装到 DSH
echo ======================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo 没有检测到 Node.js。请先安装 Node.js 22.19 或更高版本：https://nodejs.org/
  pause
  exit /b 1
)

node scripts\install.mjs
if errorlevel 1 (
  echo.
  echo 安装没有成功，请把上面的错误信息发给帮你安装的人。
  pause
  exit /b 1
)
echo.
pause
