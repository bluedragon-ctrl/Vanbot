@echo off
rem Vanbot: start the app on this computer for testing (Windows).
rem   start.bat        API server and client, opens the app
rem   start.bat test   same, but opens the brush test page (works without an API key)
rem   start.bat live   only opens the live view of the VanBot MCP server the Claude app runs
rem Without "live" the live view also opens, if the MCP server is running.
rem Both print every running live view address, if there is more than one.
rem Stop with Ctrl+C in this window (answer Y), or just close the window.
setlocal
cd /d "%~dp0"
title Vanbot

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed or not on PATH. Install Node 20 or newer from https://nodejs.org/ and run this again.
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0]) < 20 ? 1 : 0)"
if errorlevel 1 (
  for /f "delims=" %%v in ('node -v') do echo Node %%v is too old: Vanbot needs Node 20 or newer. Get it from https://nodejs.org/
  pause
  exit /b 1
)

rem "start.bat live": only open the live view of the running MCP server.
if /i "%~1"=="live" (
  call :open_live
  if errorlevel 1 pause
  exit /b 0
)

rem Install dependencies on the first run, and again whenever package-lock.json
rem has changed since the last install, e.g. after a git pull.
node -e "const fs=require('fs');const m=f=>fs.statSync(f).mtimeMs;try{process.exit(m('package-lock.json')>m('node_modules/.package-lock.json')?1:0)}catch{process.exit(1)}"
if errorlevel 1 (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo npm install failed, see the messages above.
    pause
    exit /b 1
  )
)

rem Build on every start, so the VanBot MCP server (it runs from
rem packages\server\dist) exists and matches the code. The app itself runs from
rem source, so a failed build does not stop it.
echo Building...
call npm run build
if errorlevel 1 echo Note: the build failed, see the messages above. The app still starts, but the VanBot MCP server may be missing or out of date.

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo Created .env from .env.example.
  echo Put your API key after ANTHROPIC_API_KEY= in the file that opens now, save it, close Notepad,
  echo then press a key here to continue. Without a key only the brush test page works.
  start "" notepad ".env"
  pause
)
findstr /r /c:"^ANTHROPIC_API_KEY=..*" ".env" >nul
if errorlevel 1 echo Note: ANTHROPIC_API_KEY is empty in .env, so painting with Claude will fail. The brush test page still works.

set "PAGE=/"
if /i "%~1"=="test" set "PAGE=/test.html"
echo Starting Vanbot: the app opens at http://localhost:5173%PAGE% in a few seconds.
rem Open the browser once the dev server has had time to start.
start "" /b cmd /c "ping -n 7 127.0.0.1 >nul & start "" http://localhost:5173%PAGE%"
rem Also open the live view if the Claude app is running the VanBot MCP server.
call :open_live
call npm run dev
endlocal
exit /b

rem Opens the newest VanBot MCP server's live view, whatever port it got.
rem tools\live-url.mjs also stops leftover MCP servers whose Claude app is gone,
rem and lists all live views if several Claude chats or sessions run one.
rem Sets errorlevel 1 if none is running; tools\live-url.mjs prints why.
:open_live
set "LIVE_URL="
for /f "delims=" %%u in ('node tools\live-url.mjs') do set "LIVE_URL=%%u"
if not defined LIVE_URL exit /b 1
echo Opening the VanBot live view at %LIVE_URL%
start "" "%LIVE_URL%"
exit /b 0
