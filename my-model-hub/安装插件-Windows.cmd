@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo 没有检测到 Node.js。
  echo 请先安装 Node.js 22.19 或更新的 LTS 版本：https://nodejs.org/
  echo 安装后重新双击本文件；也可以直接在 DSH 桌面版的插件管理器中选择本文件夹。
  echo.
  pause
  exit /b 1
)
node scripts\install.mjs --profile web
echo.
pause
