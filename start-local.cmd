@echo off
REM SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
REM SPDX-License-Identifier: Apache-2.0

rem Windows launcher for start-local.sh (runs it with Git Bash).
rem Usage: start-local.cmd [--setup | --check]
set "GITBASH=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%GITBASH%" set "GITBASH=%ProgramFiles(x86)%\Git\bin\bash.exe"
if not exist "%GITBASH%" (
  echo Git for Windows is needed to run this script: https://git-scm.com/download/win
  exit /b 1
)
"%GITBASH%" "%~dp0start-local.sh" %*
