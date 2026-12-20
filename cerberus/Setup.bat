@echo off
rem Opens the graphical installer (no console window). Use Install.bat for the text-mode installer.
start "" powershell -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File "%~dp0setup-gui.ps1"
