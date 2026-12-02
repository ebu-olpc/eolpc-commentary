@echo off
REM SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
REM SPDX-License-Identifier: Apache-2.0

rem Starts Local commentary. The commentator page runs this through the
rem opencommentary: link (see install-windows.cmd) and passes the link as %1.
title Local commentary
if "%~1"=="" (
  node "%~dp0helper.mjs"
) else (
  node "%~dp0helper.mjs" --launch "%~1"
)
if errorlevel 1 pause
