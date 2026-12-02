#!/bin/sh
# SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
# SPDX-License-Identifier: Apache-2.0

# Starts Local commentary (macOS / Linux). The opencommentary: link passes itself as $1.
# Keep this window open while you commentate; Ctrl+C or closing it stops everything.
HERE=$(cd "$(dirname "$0")" && pwd)
if [ -n "$1" ]; then
  exec node "$HERE/helper.mjs" --launch "$1"
fi
exec node "$HERE/helper.mjs"
