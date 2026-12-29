@echo off
setlocal
chcp 65001 >nul
title Baili - Desktop
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo 请先安装 Node.js 24 LTS，再重新双击本文件。
  pause
  exit /b 1
)
node.exe "%~dp0bridge.mjs"
if errorlevel 1 pause
