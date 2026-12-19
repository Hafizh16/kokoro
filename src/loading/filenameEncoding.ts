/**
 * Zip filename decoding. Japanese MMD zips are usually made on Windows with
 * Shift-JIS names and no UTF-8 flag; Chinese ones with GBK. We decide one encoding
 * per archive (never per entry) so that all paths in an archive stay consistent.
 */

export type NameEncoding = 'utf-8' | 'shift_jis' | 'gbk' | 'cp437';

export interface RawZipName {
  readonly bytes: Uint8Array;
  /** General-purpose bit 11: the name is UTF-8. */
  readonly utf8Flag: boolean;
  /** Info-ZIP Unicode Path extra field (0x7075), already decoded as UTF-8. */
  readonly unicodePath?: string | undefined;
}

export interface EncodingDecision {
  /** 'ascii' when no entry needed a legacy decoder. */
  readonly encoding: NameEncoding | 'ascii';
  /** False when no candidate decoded every name and CP437 was used as last resort. */
  readonly confident: boolean;
}

// Big5 is deliberately absent: nearly every Big5 byte sequence is also valid GBK,
// so it could never win on evidence. Traditional Chinese names decode as GBK.
const LEGACY_CANDIDATES: readonly Exclude<NameEncoding, 'cp437'>[] = ['utf-8', 'shift_jis', 'gbk'];

const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00A0';

export function decodeCp437(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH.charAt(b - 0x80);
  return out;
}

function hasHighByte(bytes: Uint8Array): boolean {
  for (const b of bytes) if (b >= 0x80) return true;
  return false;
}

const decoderCache = new Map<string, TextDecoder | null>();

function fatalDecoder(encoding: string): TextDecoder | null {
  if (!decoderCache.has(encoding)) {
    try {
      decoderCache.set(encoding, new TextDecoder(encoding, { fatal: true }));
    } catch {
      decoderCache.set(encoding, null); // Runtime without this legacy encoding.
    }
  }
  return decoderCache.get(encoding) ?? null;
}

function tryDecode(encoding: string, bytes: Uint8Array): string | null {
  const decoder = fatalDecoder(encoding);
  if (!decoder) return null;
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Plausibility of a decoded file name. Real Japanese names contain kana; Shift-JIS
 * bytes read as GBK (or the reverse) produce runs of half-width katakana, rare
 * ideographs, box drawing or Cyrillic instead.
 */
export function scoreDecodedName(name: string): number {
  let score = 0;
  for (const ch of name) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x20 || c === 0xfffd || (c >= 0xe000 && c <= 0xf8ff)) score -= 20;
    else if (c >= 0x3040 && c <= 0x30ff) score += 3; // hiragana, katakana
    else if (c >= 0x4e00 && c <= 0x9fff) score += 1; // common CJK ideographs
    else if (c >= 0xff61 && c <= 0xff9f) score -= 2; // half-width katakana
    else if ((c >= 0x3400 && c <= 0x4dbf) || (c >= 0xf900 && c <= 0xfaff)) score -= 2; // rare ideographs
    else if ((c >= 0x0370 && c <= 0x04ff) || (c >= 0x2500 && c <= 0x257f)) score -= 2; // Greek, Cyrillic, box drawing
  }
  return score;
}

function needsLegacyDecoding(name: RawZipName): boolean {
  return !name.utf8Flag && name.unicodePath === undefined && hasHighByte(name.bytes);
}

export function detectArchiveEncoding(names: readonly RawZipName[]): EncodingDecision {
  const legacy = names.filter(needsLegacyDecoding).map((n) => n.bytes);
  if (legacy.length === 0) return { encoding: 'ascii', confident: true };

  let best: { encoding: NameEncoding; score: number } | null = null;
  for (const encoding of LEGACY_CANDIDATES) {
    let total = 0;
    let ok = true;
    for (const bytes of legacy) {
      const decoded = tryDecode(encoding, bytes);
      if (decoded === null) {
        ok = false;
        break;
      }
      total += scoreDecodedName(decoded);
    }
    if (!ok) continue;
    // Valid UTF-8 from legacy bytes is vanishingly rare, so UTF-8 wins outright.
    if (encoding === 'utf-8') return { encoding, confident: true };
    // Strictly greater keeps the earlier (more MMD-typical) candidate on ties.
    if (best === null || total > best.score) best = { encoding, score: total };
  }
  if (best) return { encoding: best.encoding, confident: true };
  return { encoding: 'cp437', confident: false };
}

export function decodeZipName(name: RawZipName, decision: EncodingDecision): string {
  let decoded: string;
  if (name.unicodePath !== undefined) decoded = name.unicodePath;
  else if (name.utf8Flag) decoded = new TextDecoder('utf-8').decode(name.bytes);
  else if (!hasHighByte(name.bytes)) decoded = decodeCp437(name.bytes);
  else if (decision.encoding === 'ascii' || decision.encoding === 'cp437') decoded = decodeCp437(name.bytes);
  else decoded = tryDecode(decision.encoding, name.bytes) ?? decodeCp437(name.bytes);
  // macOS archivers store decomposed kana (NFD); PMX references are composed.
  return decoded.normalize('NFC');
}
