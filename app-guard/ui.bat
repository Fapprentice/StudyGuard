@echo off
cd /d "%~dp0"
title App Guard (guard + ui)
rem 界面和计时必须一起跑：只开 --ui 不计时，也不会主动播报
node guard.mjs --all
pause
