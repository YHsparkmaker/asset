@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto :nonode
title Asset Check Assistant
echo.
echo Starting Asset Check Assistant...
echo Keep this window open and follow the LAN URL below.
echo Press Ctrl+C to stop the server.
echo.
node server.mjs --open
if errorlevel 1 pause
goto :eof

:nonode
echo.
echo Node.js was not found on this computer.
echo You can still open the offline HTML file in this folder directly in your browser.
echo Or install Node.js from https://nodejs.org and run this launcher again.
echo.
pause
exit /b 1
