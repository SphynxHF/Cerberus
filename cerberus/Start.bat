@echo off
title Cerberus
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
