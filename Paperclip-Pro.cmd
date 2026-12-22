@echo off
title Paperclip Pro (closing this window stops it)
node "%~dp0app\server.mjs"
if errorlevel 1 pause
