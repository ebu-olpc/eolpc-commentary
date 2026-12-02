// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Which Stream Deck layout Companion shows, picked on the commentator page.
 *
 * Every layout is a page in Companion at a fixed number (imported once from
 * companion/commentary-decks.companionconfig). Page 90 is a switch page: its key
 * in column k puts surface 0 on page DECK_LAYOUTS[k].page. The commentator page
 * presses that key through Companion's HTTP API on this computer, when the
 * choice changes and when the desk opens.
 *
 * Companion answers 204 to any press, even on a page it does not have, so a
 * reply only says Companion is there; whether the pack is imported shows on the deck.
 */
import { h, store } from './util';

export interface DeckLayout {
  id: string;
  label: string;
  /** Companion page number. */
  page: number;
  /** For which desk: one commentator, a desk for two, or both. */
  desk: 'single' | 'duo';
}

/** The same table as DECK_PAGES in companion/build-configs.mjs (column k on the switch page = entry k). */
export const DECK_LAYOUTS: DeckLayout[] = [
  { id: 'plus-xl-0', label: 'Stream Deck + XL, 0°', page: 91, desk: 'single' },
  { id: 'plus-xl-180', label: 'Stream Deck + XL, 180°', page: 92, desk: 'single' },
  { id: 'plus-xl-0', label: 'Stream Deck + XL, 0°', page: 93, desk: 'duo' },
  { id: 'plus-xl-180', label: 'Stream Deck + XL, 180°', page: 94, desk: 'duo' },
  { id: 'plus-0', label: 'Stream Deck +, 0°', page: 95, desk: 'single' },
  { id: 'plus-180', label: 'Stream Deck +, 180°', page: 96, desk: 'single' },
  { id: 'xl', label: 'Stream Deck XL', page: 97, desk: 'single' },
  { id: 'xl', label: 'Stream Deck XL', page: 98, desk: 'duo' },
];
export const SWITCH_PAGE = 90;
export const COMPANION_API_PORT = 8000;

/** Presses the switch key for a layout; false if Companion did not answer. */
export async function showDeckLayout(layout: DeckLayout, port: number): Promise<boolean> {
  const column = DECK_LAYOUTS.indexOf(layout);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/location/${SWITCH_PAGE}/0/${column}/press`, { method: 'POST' });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The "Stream Deck layout" picker for the desk's Stream Deck panel: the layouts
 * for this desk, Companion's API port, and a line saying what was done. Shows
 * the remembered layout on the deck at once.
 */
export function deckLayoutPicker(desk: 'single' | 'duo'): HTMLElement {
  const layouts = DECK_LAYOUTS.filter((l) => l.desk === desk);
  const select = h('select', {}, h('option', { value: '' }, 'Leave the deck as it is'), ...layouts.map((l) => h('option', { value: l.id }, l.label)));
  select.value = store.get(`deckLayout.${desk}`, '');
  const port = h('input', { type: 'number', min: '1', max: '65535', value: String(store.get('companionApiPort', COMPANION_API_PORT)) });
  const note = h('p', { class: 'muted keys' });
  const apply = async () => {
    const layout = layouts.find((l) => l.id === select.value);
    if (!layout) {
      note.textContent = 'The deck keeps whatever page Companion shows.';
      return;
    }
    const ok = await showDeckLayout(layout, Number(port.value) || COMPANION_API_PORT);
    note.textContent = ok
      ? `Companion answered: the deck should now show page ${layout.page} (${layout.label}). If it did not change, import companion/commentary-decks.companionconfig in Companion once (pages ${SWITCH_PAGE}–98).`
      : `Companion did not answer on port ${port.value}. Is it running on this computer, with its HTTP API on that port?`;
  };
  select.addEventListener('change', () => {
    store.set(`deckLayout.${desk}`, select.value);
    void apply();
  });
  port.addEventListener('change', () => {
    store.set('companionApiPort', Number(port.value) || COMPANION_API_PORT);
    void apply();
  });
  void apply();
  return h('div', { class: 'deck-layout' }, h('label', {}, 'Stream Deck layout', select), h('label', {}, 'Companion API port', port), note);
}
