// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { defineConfig } from 'vite';

// In dev, run `npm start` (the commentary server on :8080) alongside `npm run dev`.
const server = 'http://localhost:8080';

export default defineConfig({
  server: {
    port: 5173,
    proxy: {
      '/ol': server,
      '/ic': server,
      '/config': server,
      '/api': server,
      '/ws': { target: server.replace('http', 'ws'), ws: true },
    },
  },
});
