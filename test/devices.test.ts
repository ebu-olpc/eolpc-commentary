// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { describeProfile, detectKind, profileFor, profileToApply } from '../src/devices';

describe('sound device profiles', () => {
  it('recognises the device from its names', () => {
    expect(detectKind('RØDECaster Mic 1', 'RØDECaster Chat (headphones)')).toBe('rodecaster');
    expect(detectKind('Chat Mic (RODECaster Pro II Chat)')).toBe('rodecaster');
    expect(detectKind('Microphone (Elgato Wave XLR)')).toBe('wave');
    expect(detectKind('Wave:3')).toBe('wave');
    expect(detectKind('Headset Microphone (Sennheiser SC 165 USB)', 'Headset Earphone (Sennheiser SC 165 USB)')).toBe('other');
    expect(detectKind('Microwave oven')).toBe('other');
    // The microphone decides; the headphones only when the microphone is unknown.
    expect(detectKind('USB PnP Sound Device', 'RØDECaster Main')).toBe('rodecaster');
  });

  it('a mixer gets no sidetone or partner from the page, a headset gets both', () => {
    expect(profileFor('rodecaster', true)).toEqual({ sidetoneLevel: 0, otherLevel: 0 });
    expect(profileFor('wave', false)).toEqual({ sidetoneLevel: 0 });
    expect(profileFor('other', true)).toEqual({ sidetoneLevel: 0.25, otherLevel: 0.8 });
    expect(profileFor('other', false)).toEqual({ sidetoneLevel: 0.25 });
    expect(describeProfile(profileFor('other', true), 'Ben')).toBe('sidetone 25 %, hear Ben 80 %');
  });

  it('is applied once per set of devices', () => {
    const first = profileToApply('Headset Mic', 'Headset Out', false, '');
    expect(first?.kind).toBe('other');
    expect(profileToApply('Headset Mic', 'Headset Out', false, first!.key)).toBeNull();
    // Another device, or the desk for two, applies again.
    expect(profileToApply('RØDECaster Mic 1', 'Headset Out', false, first!.key)?.kind).toBe('rodecaster');
    expect(profileToApply('Headset Mic', 'Headset Out', true, first!.key)).not.toBeNull();
  });
});
