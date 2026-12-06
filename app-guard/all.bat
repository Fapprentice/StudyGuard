@echo off
cd /d "%~dp0"
title App Guard (guard + ui)

node guard.mjs --all
pause
