@echo off
title OpenJarvis
wsl.exe -d Ubuntu-24.04 --cd "%~dp0." --exec /usr/bin/python3 ./launcher.py run
if errorlevel 1 pause
