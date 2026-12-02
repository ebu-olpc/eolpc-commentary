// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { PROGRAM_FILE, fetchDownloads, fetchSrtConfig, launchHelper, probeHelper, thisSystem, type DownloadInfo, type HelperHealth, type SrtConfig } from './local';
import { describeEndpoint } from './srt-form';
import { h, store } from './util';

/**
 * The setup screen's Local commentary box (local SRT productions): this link's
 * SRT settings from the server (one per commentator at this computer), whether
 * Local commentary runs here and is allowed for this site, Start Local
 * commentary, and install steps with this server's download.
 */
export function localSetup(o: {
  /** One commentator token per commentator at this computer. */
  tokens: string[];
  /** The setup screen is still shown (checking stops when it is not). */
  isActive: () => boolean;
  /** Called when the settings arrive or Local commentary becomes ready (or stops being). */
  onChange: () => void;
}): { el: HTMLElement; ready: () => boolean; configs: () => SrtConfig[]; stop: () => void } {
  const box = h('div', { class: 'local-box' }, h('p', { class: 'muted' }, 'Checking Local commentary…'));
  let configs: SrtConfig[] = [];
  let helper: HelperHealth | null = null;
  let timer: number | undefined;
  const ready = () => !!helper?.ready && helper.allowed && configs.length === o.tokens.length;

  const startBtn = h('button', { type: 'button', class: 'primary' }, 'Start Local commentary');
  const insecureSite = window.location.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
  // A browser silently ignores a link no app is registered for, so say so if nothing starts.
  let launchedAt = 0;
  startBtn.addEventListener('click', () => {
    launchedAt = Date.now();
    launchHelper();
    void check();
  });

  // Install steps, offered with this server's download of the program file
  // for this system. Shown open until Local commentary has run on this computer.
  const system = thisSystem();
  let downloads: DownloadInfo | null = null;
  const installHelp = h('details', { class: 'install' });
  installHelp.open = !store.get('localSeen', false);
  const renderInstall = () => {
    const file = downloads?.files.find((f) => f.system === system);
    const steps: (Node | string)[] = [
      h('summary', {}, 'First time on this computer? Install Local commentary'),
      h('p', { class: 'muted keys' }, 'Local commentary is a small program that connects this page to the production. Install it once per computer; no administrator rights needed.'),
    ];
    const ol = h('ol', { class: 'steps' });
    if (file) {
      const name = system === 'windows-x64' ? 'Local commentary for Windows' : 'Local commentary for Linux';
      ol.append(
        h('li', {}, h('a', { class: 'button primary', href: `/download/local-commentary/${file.file}`, download: file.file }, `Download ${name}`), ` (${Math.round(file.size / 1048576)} MB)`),
      );
    } else if (downloads?.state === 'building') {
      ol.append(h('li', {}, 'The download is being prepared on the server. It appears here in a few minutes.'));
    } else {
      ol.append(h('li', {}, `Get ${system ? PROGRAM_FILE[system] : 'the local-commentary folder'} from your producer.`));
    }
    if (system === 'windows-x64') {
      ol.append(
        h('li', {}, 'Open the downloaded file (in Chrome: the download arrow at the top right). If Chrome asks, choose ', h('b', {}, 'Keep'), '. If Windows says ', h('i', {}, 'Windows protected your PC'), ', press ', h('b', {}, 'More info'), ' and then ', h('b', {}, 'Run anyway'), '.'),
        h('li', {}, 'A black window opens. Leave it open: the first time it fetches what it needs, which can take a few minutes.'),
        h('li', {}, 'Come back here and press ', h('b', {}, 'Start Local commentary'), '. If Chrome asks to open Local commentary, tick ', h('b', {}, 'Always allow'), ' and press ', h('b', {}, 'Open'), '.'),
      );
    } else if (system) {
      ol.append(
        h('li', {}, 'Install ffmpeg (', h('code', {}, 'sudo apt install ffmpeg'), '), then in a terminal: ', h('code', {}, `chmod +x ${PROGRAM_FILE[system]} && ./${PROGRAM_FILE[system]}`)),
        h('li', {}, 'Come back here and press ', h('b', {}, 'Start Local commentary'), '. If the browser asks to open Local commentary, allow it.'),
      );
    } else {
      ol.append(
        h('li', {}, 'In Terminal: ', h('code', {}, 'brew install node ffmpeg'), ', then ', h('code', {}, 'sh install-macos.sh'), ' in that folder.'),
        h('li', {}, 'Come back here and press ', h('b', {}, 'Start Local commentary'), '.'),
      );
    }
    installHelp.replaceChildren(...steps, ol);
  };
  renderInstall();
  const loadDownloads = async () => {
    downloads = await fetchDownloads();
    renderInstall();
    // Offer the file as soon as the server has built it.
    if (downloads?.state === 'building' && o.isActive()) window.setTimeout(() => void loadDownloads(), 30_000);
  };
  void loadDownloads();

  const render = (error?: string) => {
    const rows: (Node | string)[] = [];
    if (error) rows.push(h('p', { class: 'error' }, error));
    else if (configs.length) {
      const [first] = configs;
      rows.push(
        h(
          'p',
          { class: 'muted keys' },
          `${first.production}: incoming stream from ${describeEndpoint(first.input)}${first.pgm ? `, PGM from ${describeEndpoint(first.pgm)}` : ''}, commentary to ${configs
            .map((c) => describeEndpoint(c.output))
            .join(' and ')}.`,
        ),
      );
    }
    if (!helper) {
      rows.push(h('p', { class: 'error' }, 'Local commentary is not running on this computer.'), startBtn);
      if (launchedAt && Date.now() - launchedAt > 8000) {
        rows.push(h('p', { class: 'error' }, 'Nothing started: Local commentary is probably not installed on this computer yet. Follow the steps below.'));
        installHelp.open = true;
      }
      rows.push(installHelp);
    } else if (!helper.allowed && insecureSite) {
      // Local commentary only accepts https:// sites and pages on this computer through its link.
      rows.push(
        h(
          'p',
          { class: 'error' },
          `Local commentary cannot be allowed for ${window.location.origin}: it only accepts https:// sites and pages opened as http://localhost. ` +
            `Open this link on the computer that runs the server with localhost in place of ${window.location.hostname}, or start Local commentary with ` +
            `LOCAL_COMMENTARY_ORIGINS=${window.location.origin}.`,
        ),
      );
    } else if (!helper.allowed) {
      // Right after installing: it runs, but only the link tells it which site to trust.
      rows.push(h('p', { class: 'error' }, 'Almost ready: Local commentary is running. Press Start Local commentary to connect it to this page.'), startBtn);
    } else if (!helper.ready) {
      rows.push(h('p', { class: 'error' }, `Local commentary has a problem: ${helper.problems.join(' ') || 'starting…'}`));
    } else {
      rows.push(h('p', { class: 'ok' }, `✓ Local commentary ${helper.version} is running (video encoder ${helper.encoder}).`));
      if (helper.busy) rows.push(h('p', { class: 'muted keys' }, 'It is already in use on this computer; joining here takes it over.'));
    }
    box.replaceChildren(...rows);
    o.onChange();
  };

  const check = async () => {
    window.clearTimeout(timer);
    helper = await probeHelper();
    if (helper) store.set('localSeen', true);
    render();
    // Keep checking until the commentator joins.
    if (o.isActive()) timer = window.setTimeout(() => void check(), ready() ? 5000 : 1500);
  };

  Promise.all(o.tokens.map((t) => fetchSrtConfig(t)))
    .then((list) => {
      configs = list;
      void check();
    })
    .catch((err) => render(`This link's SRT settings could not be loaded: ${(err as Error).message}`));

  return { el: box, ready, configs: () => configs, stop: () => window.clearTimeout(timer) };
}
