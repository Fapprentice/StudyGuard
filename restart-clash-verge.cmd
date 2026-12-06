@echo off
chcp 65001 >nul
title 重启 Clash Verge 以应用新订阅
echo.
echo 将结束 Clash Verge 与内核，然后重新启动。
echo 请在弹出的 UAC 窗口点「是」。
echo.
taskkill /F /IM clash-verge.exe >nul 2>&1
taskkill /F /IM verge-mihomo.exe >nul 2>&1
timeout /t 2 /nobreak >nul
start "" "C:\Program Files\Clash Verge\clash-verge.exe"
echo 已发起重启。等待 10 秒后可在浏览器确认网络。
timeout /t 6 /nobreak >nul
exit /b 0
