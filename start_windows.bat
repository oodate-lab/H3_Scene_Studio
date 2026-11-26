@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22以上をインストールしてください。
  echo https://nodejs.org/
  pause
  exit /b 1
)
node -e "if(Number(process.versions.node.split('.')[0])<22)process.exit(1)"
if errorlevel 1 (
  echo Node.js 22以上が必要です。
  pause
  exit /b 1
)
start "H3 Scene Studio" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:3030"
node server.mjs
pause
