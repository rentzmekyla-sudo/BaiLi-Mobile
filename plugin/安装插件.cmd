@echo off
setlocal
chcp 65001 >nul
title Baili - Codex Plugin
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo 请先安装 Node.js 24 LTS，之后重新打开本文件。
  pause
  exit /b 1
)
node.exe "%~dp0install.mjs"
set "baili_result=%errorlevel%"
pause
exit /b %baili_result%
