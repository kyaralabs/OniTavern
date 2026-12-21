@echo off
pushd "%~dp0"
where node >nul 2>&1 || goto missing
where npm >nul 2>&1 || goto missing
node src/check-node.js || goto failed
set NODE_ENV=production
node --import ./src/install-dependencies.ts server.js %* || goto failed
pause
popd
exit /b

:missing
echo Install Node.js 26 LTS with npm from https://nodejs.org/ and start again. 1>&2
:failed
pause
popd
exit /b 1
