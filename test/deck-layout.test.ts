// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import zlib from 'node:zlib';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DECK_LAYOUTS, SWITCH_PAGE, showDeckLayout } from '../src/deck-layout';

const pack = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL('../companion/commentary-decks.companionconfig', import.meta.url))).toString());

describe('Stream Deck layout picker and the Companion pack', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('each switch key opens the page the picker names, and that page is in the pack', () => {
    const keys = pack.pages[SWITCH_PAGE].controls[0];
    DECK_LAYOUTS.forEach((layout, column) => {
      const action = keys[column].steps[0].action_sets.down[0];
      expect(action.definitionId).toBe('set_page_byindex');
      expect(action.options.page).toBe(layout.page);
      expect(action.options.controller).toBe(0);
      expect(pack.pages[layout.page]).toBeDefined();
    });
  });

  test('pages match their desk: two module connections for a desk for two, one otherwise; + XL pages have knobs', () => {
    const uses = (page: { controls: Record<string, Record<string, unknown>> }) => new Set(JSON.stringify(page.controls).match(/commentaryOpenIntercom2?"/g));
    for (const layout of DECK_LAYOUTS) {
      const page = pack.pages[layout.page];
      expect(uses(page).has('commentaryOpenIntercom2"')).toBe(layout.desk === 'duo');
      const rotary = JSON.stringify(page.controls).includes('"rotaryActions":true');
      expect(rotary).toBe(/plus/.test(layout.id));
    }
    expect(Object.keys(pack.instances).sort()).toEqual(['commentaryOpenIntercom', 'commentaryOpenIntercom2']);
  });

  test('every INTERCOM and COUGH key in every export is momentary, and every ON AIR key dims while they are held', () => {
    const files = fs.readdirSync(new URL('../companion/', import.meta.url)).filter((f) => f.endsWith('.companionconfig'));
    expect(files.length).toBeGreaterThan(1);
    type Action = { definitionId: string; options: { channelIndex?: number } };
    type Control = { style?: { text: string }; feedbacks?: { options: { expression?: string } }[]; steps?: Record<string, { action_sets: { down?: Action[]; up?: Action[] } }> };
    let intercomKeys = 0;
    let coughKeys = 0;
    let onAirKeys = 0;
    for (const file of files) {
      const cfg = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL(`../companion/${file}`, import.meta.url))).toString());
      const pages = cfg.pages ?? { 0: cfg.page };
      for (const p of Object.values(pages) as { controls: Record<string, Record<string, Control>> }[]) {
        for (const ctl of Object.values(p.controls).flatMap((row) => Object.values(row))) {
          const sets = ctl.steps?.[0]?.action_sets ?? {};
          const down = sets.down ?? [];
          const up = sets.up ?? [];
          // No key may latch INTERCOM (call 2 toggle) on any page.
          const onCall2 = (a: Action) => a.options.channelIndex === 2;
          expect(down.filter((a) => onCall2(a) && a.definitionId === 'toggle_input_mute'), `${file}: ${ctl.style?.text}`).toEqual([]);
          if (down.some((a) => onCall2(a) && a.definitionId === 'push_to_talk_start')) {
            intercomKeys++;
            expect(up.some((a) => onCall2(a) && a.definitionId === 'push_to_talk_stop'), `${file}: INTERCOM release`).toBe(true);
          }
          if (down.some((a) => a.definitionId === 'toggle_global_mute')) {
            coughKeys++;
            expect(up.filter((a) => a.definitionId === 'toggle_global_mute').length, `${file}: COUGH release`).toBe(down.filter((a) => a.definitionId === 'toggle_global_mute').length);
          }
          if (down.some((a) => a.options.channelIndex === 1 && /toggle_input_mute|push_to_talk_start/.test(a.definitionId))) {
            onAirKeys++;
            expect(JSON.stringify(ctl.feedbacks), `${file}: ON AIR dims`).toContain('Channel1IsSomeoneSpeaking');
          }
        }
      }
    }
    expect(intercomKeys).toBeGreaterThan(0);
    expect(coughKeys).toBeGreaterThan(0);
    expect(onAirKeys).toBeGreaterThan(0);
  });

  test('upside down: the knobs move to row 0 and the strip to row 1; the keys keep their order below', () => {
    const page = (n: number) => pack.pages[n].controls;
    const knobRow = (c: Record<string, Record<string, { options: { rotaryActions: boolean } }>>) =>
      Object.keys(c).filter((r) => Object.values(c[r]).some((ctl) => ctl.options.rotaryActions));
    expect(knobRow(page(91))).toEqual(['5']);
    expect(knobRow(page(92))).toEqual(['0']);
    expect(page(92)[2]).toEqual(page(91)[0]); // ON AIR's row, next to the knobs
    expect(page(92)[1]).toEqual(page(91)[4]); // the strip
    expect(knobRow(page(96))).toEqual(['0']);
    expect(page(96)[2]).toEqual(page(95)[0]);
  });

  test('the press goes to the switch key of that layout on this computer', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const layout = DECK_LAYOUTS.find((l) => l.desk === 'duo' && l.id === 'plus-xl-180')!;
    expect(await showDeckLayout(layout, 8000)).toBe(true);
    expect(fetch).toHaveBeenCalledWith(`http://127.0.0.1:8000/api/location/${SWITCH_PAGE}/0/${DECK_LAYOUTS.indexOf(layout)}/press`, { method: 'POST' });
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    expect(await showDeckLayout(layout, 8000)).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    expect(await showDeckLayout(layout, 8000)).toBe(false);
  });
});
