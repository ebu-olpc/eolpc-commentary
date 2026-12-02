// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { mountCommentator } from './commentator';
import { mountProducer } from './producer';

const app = document.getElementById('app')!;
const params = new URLSearchParams(window.location.search);

if (window.location.pathname.startsWith('/producer') || params.has('producer')) {
  mountProducer(app);
} else if (window.location.pathname.startsWith('/latency')) {
  // The video delay reader (with its QR decoder) loads only here.
  void import('./latency').then((m) => m.mountLatency(app));
} else {
  mountCommentator(app);
}
