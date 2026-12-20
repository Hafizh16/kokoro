import { describe, expect, it } from 'vitest';
import { alignPanels, readMorphPanels, resolvePanels } from '../src/loading/morphPanels';
import { buildPmdWithMorphs, buildPmxWithMorphs } from './helpers/modelWriter';

describe('readMorphPanels', () => {
  it('reads names and panels from a PMX, across every offset type', () => {
    const bytes = buildPmxWithMorphs([
      { name: 'まばたき', panel: 2, type: 1 },
      { name: 'あ', panel: 3, type: 1, offsets: 0 },
      { name: '真面目', panel: 1, type: 2 },
      { name: '照れ', panel: 4, type: 8 },
      { name: 'グループ', panel: 4, type: 0, offsets: 3 },
      { name: 'uv', panel: 4, type: 3 },
      { name: 'flip', panel: 4, type: 9 },
      { name: 'impulse', panel: 0, type: 10 },
    ]);
    expect(readMorphPanels(bytes, 'pmx')).toEqual([
      { name: 'まばたき', panel: 'eye' },
      { name: 'あ', panel: 'mouth' },
      { name: '真面目', panel: 'brow' },
      { name: '照れ', panel: 'other' },
      { name: 'グループ', panel: 'other' },
      { name: 'uv', panel: 'other' },
      { name: 'flip', panel: 'other' },
      { name: 'impulse', panel: 'system' },
    ]);
  });

  it('reads Shift-JIS names and panels from a PMD', () => {
    // "base", "あ" (0x82A0), "まばたき" (82DC 82CE 82BD 82AB)
    const bytes = buildPmdWithMorphs([
      { nameSjis: [0x62, 0x61, 0x73, 0x65], panel: 0, offsets: 3 },
      { nameSjis: [0x82, 0xa0], panel: 3 },
      { nameSjis: [0x82, 0xdc, 0x82, 0xce, 0x82, 0xbd, 0x82, 0xab], panel: 2 },
    ]);
    expect(readMorphPanels(bytes, 'pmd')).toEqual([
      { name: 'base', panel: 'system' },
      { name: 'あ', panel: 'mouth' },
      { name: 'まばたき', panel: 'eye' },
    ]);
  });

  it('returns null rather than guessing on a damaged table', () => {
    const truncated = buildPmxWithMorphs([{ name: 'あ', panel: 3, type: 1, offsets: 4 }]).slice(0, -30);
    expect(readMorphPanels(truncated, 'pmx')).toBeNull();
    const broken = buildPmxWithMorphs([{ name: 'あ', panel: 3, type: 11 }]);
    expect(readMorphPanels(broken, 'pmx')).toBeNull();
    expect(readMorphPanels(new Uint8Array([1, 2, 3]), 'pmd')).toBeNull();
  });
});

describe('alignPanels and resolvePanels', () => {
  it('aligns by index when names agree, by name when the loader drops the base morph', () => {
    const records = [
      { name: 'base', panel: 'system' as const },
      { name: 'あ', panel: 'mouth' as const },
      { name: 'まばたき', panel: 'eye' as const },
    ];
    expect(alignPanels(records, [{ name: 'base' }, { name: 'あ' }, { name: 'まばたき' }])).toEqual(['system', 'mouth', 'eye']);
    expect(alignPanels(records, [{ name: 'あ' }, { name: 'まばたき' }, { name: 'new' }])).toEqual(['mouth', 'eye', null]);
    expect(alignPanels(null, [{ name: 'あ' }])).toEqual([null]);
  });

  it('falls back to the recognized channel, then to other', () => {
    expect(resolvePanels(['brow', null, 'system', null], { a: 1, blink: 2 }, 5)).toEqual(['brow', 'mouth', 'eye', 'other', 'other']);
  });
});
