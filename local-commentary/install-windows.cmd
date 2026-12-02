@echo off
REM SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
REM SPDX-License-Identifier: Apache-2.0

rem Sets up Local commentary for this Windows user. No administrator rights needed:
rem   - downloads MediaMTX into bin\ (and ffmpeg, if none is installed)
rem   - registers the opencommentary: link, so the commentator page can start it
setlocal
set "HERE=%~dp0"
where node >nul 2>nul || (
  echo Node.js is needed. Without admin rights: download the Windows .zip of the LTS version from
  echo https://nodejs.org/en/download , unzip it and add that folder to your user PATH.
  pause
  exit /b 1
)
if not exist "%HERE%bin\mediamtx.exe" (
  where ffmpeg >nul 2>nul && node "%HERE%fetch-tools.mjs" || node "%HERE%fetch-tools.mjs" --ffmpeg
  if errorlevel 1 ( pause & exit /b 1 )
)
reg add "HKCU\Software\Classes\opencommentary" /ve /d "URL:Local commentary" /f >nul
reg add "HKCU\Software\Classes\opencommentary" /v "URL Protocol" /d "" /f >nul
reg add "HKCU\Software\Classes\opencommentary\shell\open\command" /ve /d "\"%HERE%start.cmd\" \"%%1\"" /f >nul
echo.
echo Local commentary is installed. The commentator page starts it when needed;
echo you can also start it yourself with start.cmd.
pause
