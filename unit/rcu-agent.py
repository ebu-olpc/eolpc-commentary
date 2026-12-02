#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
# SPDX-License-Identifier: Apache-2.0

"""Commentary unit agent: restart and shut down the unit from its own screen.

Listens on 127.0.0.1 only (RCU_AGENT_PORT, default 8920). A page on the unit asks
it for /unit: on a unit it answers, so the page shows "Restart unit" and "Shut
down unit"; on any other computer nothing answers and the buttons never appear.

Only the commentary server's pages (RCU_SERVER) and the unit's own start page
(a file:// page, Origin "null") may use it: other sites get 403, and browsers
send an Origin with every cross-site request. Power actions go through
systemctl, allowed for this user by the polkit rule unit/setup.sh installs.

  GET  /unit             {"unit": "<hostname>"}
  POST /power/restart    202, then reboots
  POST /power/shutdown   202, then powers off

RCU_AGENT_DRY_RUN=1 only logs the action (tests).
"""
import json
import os
import socket
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("RCU_AGENT_PORT", "8920"))
SERVER = os.environ.get("RCU_SERVER", "").rstrip("/")
ALLOWED = {o for o in (SERVER, "null") if o}
ACTIONS = {"/power/restart": "reboot", "/power/shutdown": "poweroff"}
DRY_RUN = os.environ.get("RCU_AGENT_DRY_RUN") == "1"


class Agent(BaseHTTPRequestHandler):
    server_version = "rcu-agent"
    # Every answer has a Content-Length, so connections can be kept (HTTP/1.0 ones confuse some clients).
    protocol_version = "HTTP/1.1"

    def _origin_ok(self):
        return self.headers.get("Origin") in ALLOWED

    def _send(self, status, body=None):
        data = json.dumps(body).encode() if body is not None else b""
        self.send_response(status)
        origin = self.headers.get("Origin")
        if origin in ALLOWED:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            # Chrome's Local Network Access preflight from the https server.
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Cache-Control", "no-store")
        if data:
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self._send(204 if self._origin_ok() else 403)

    def do_GET(self):
        if self.path != "/unit":
            return self._send(404, {"error": "not found"})
        if not self._origin_ok():
            return self._send(403, {"error": "not allowed for this site"})
        self._send(200, {"unit": socket.gethostname()})

    def do_POST(self):
        action = ACTIONS.get(self.path)
        if not action:
            return self._send(404, {"error": "not found"})
        if not self._origin_ok():
            return self._send(403, {"error": "not allowed for this site"})
        self.log_message("%s requested by %s", action, self.headers.get("Origin"))
        self._send(202, {"action": action})
        # Answer first, then act: the page shows "Shutting down…" before the screen goes.
        if DRY_RUN:
            print(f"dry run: systemctl {action}", flush=True)
        else:
            threading.Timer(1.0, lambda: subprocess.run(["systemctl", action], check=False)).start()


if __name__ == "__main__":
    # Bound before saying so: whoever waits for this line can connect at once.
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Agent)
    print(f"rcu-agent on 127.0.0.1:{PORT}, for {', '.join(sorted(ALLOWED))}", flush=True)
    server.serve_forever()
