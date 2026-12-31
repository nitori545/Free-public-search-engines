export interface StripResult {
  buffer: Buffer;
  format: 'jpeg' | 'png' | 'webp' | 'gif' | 'mp3' | 'flac' | 'ogg' | 'wav' | 'unknown';
  stripped: boolean;
  originalBytes: number;
  cleanBytes: number;
  bytesRemoved: number;
  removedTags: string[];
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_KEEP_CHUNKS = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'acTL',
  'fcTL',
  'fdAT',
]);

const WAV_KEEP_CHUNKS = new Set(['fmt ', 'data', 'fact']);

const OGG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let r = i << 24;
    for (let j = 0; j < 8; j += 1) {
      r = (r & 0x80000000) !== 0 ? ((r << 1) ^ 0x04c11db7) >>> 0 : (r << 1) >>> 0;
    }
    table[i] = r >>> 0;
  }
  return table;
})();

function oggCrc32(buf: Buffer): number {
  let crc = 0;
  for (let i = 0; i < buf.length; i += 1) {
    crc = (((crc << 8) >>> 0) ^ OGG_CRC_TABLE[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

function recordTag(list: string[], tag: string): void {
  if (!list.includes(tag)) list.push(tag);
}

function makeResult(
  original: Buffer,
  cleaned: Buffer,
  format: StripResult['format'],
  removedTags: string[]
): StripResult {
  const bytesRemoved = Math.max(0, original.length - cleaned.length);
  return {
    buffer: cleaned,
    format,
    stripped: removedTags.length > 0 && cleaned.length <= original.length,
    originalBytes: original.length,
    cleanBytes: cleaned.length,
    bytesRemoved,
    removedTags,
  };
}

function stripJpeg(input: Buffer): StripResult {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) {
    return makeResult(input, input, 'unknown', []);
  }

  const out: Buffer[] = [input.subarray(0, 2)];
  const removed: string[] = [];
  let pos = 2;

  while (pos < input.length) {
    if (input[pos] !== 0xff) {
      // Unexpected framing; return original safely so image never corrupts
      return makeResult(input, input, 'jpeg', []);
    }
    while (pos < input.length && input[pos] === 0xff) pos += 1;
    if (pos >= input.length) break;

    const marker = input[pos];
    pos += 1;

    // Start of scan or end of image: copy remainder verbatim
    if (marker === 0xda) {
      out.push(Buffer.from([0xff, marker]));
      out.push(input.subarray(pos));
      break;
    }
    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, marker]));
      break;
    }
    // Standalone markers without payload length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      out.push(Buffer.from([0xff, marker]));
      continue;
    }

    if (pos + 2 > input.length) {
      return makeResult(input, input, 'jpeg', []);
    }
    const segLen = input.readUInt16BE(pos);
    if (segLen < 2 || pos + segLen > input.length) {
      return makeResult(input, input, 'jpeg', []);
    }

    const segmentEnd = pos + segLen;
    // Strip APP1-APP15 (EXIF, XMP, IPTC, ICC, C2PA, Adobe) and COM comments
    if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) {
      const label =
        marker === 0xfe
          ? 'COM'
          : marker === 0xe1
            ? 'EXIF/XMP'
            : marker === 0xe2
              ? 'APP2/ICC'
              : marker === 0xed
                ? 'IPTC'
                : `APP${marker - 0xe0}`;
      recordTag(removed, label);
    } else {
      out.push(Buffer.from([0xff, marker]));
      out.push(input.subarray(pos, segmentEnd));
    }

    pos = segmentEnd;
  }

  return makeResult(input, Buffer.concat(out), 'jpeg', removed);
}

function stripPng(input: Buffer): StripResult {
  if (input.length < 33 || !input.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return makeResult(input, input, 'unknown', []);
  }

  const out: Buffer[] = [input.subarray(0, 8)];
  const removed: string[] = [];
  let pos = 8;

  while (pos + 12 <= input.length) {
    const length = input.readUInt32BE(pos);
    const type = input.toString('ascii', pos + 4, pos + 8);
    const total = 12 + length;
    if (pos + total > input.length) {
      return makeResult(input, input, 'png', []);
    }

    if (PNG_KEEP_CHUNKS.has(type)) {
      out.push(input.subarray(pos, pos + total));
    } else {
      recordTag(removed, type);
    }

    pos += total;
    if (type === 'IEND') break;
  }

  if (out.length < 3) {
    return makeResult(input, input, 'png', []);
  }

  return makeResult(input, Buffer.concat(out), 'png', removed);
}

function stripWebp(input: Buffer): StripResult {
  if (
    input.length < 16 ||
    input.toString('ascii', 0, 4) !== 'RIFF' ||
    input.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    return makeResult(input, input, 'unknown', []);
  }

  const chunks: Buffer[] = [];
  const removed: string[] = [];
  let pos = 12;

  while (pos + 8 <= input.length) {
    const fourcc = input.toString('ascii', pos, pos + 4);
    const size = input.readUInt32LE(pos + 4);
    const paddedSize = size + (size % 2);
    if (pos + 8 + size > input.length) {
      return makeResult(input, input, 'webp', []);
    }

    const chunkSlice = input.subarray(pos, Math.min(input.length, pos + 8 + paddedSize));
    if (fourcc === 'EXIF' || fourcc === 'XMP ' || fourcc === 'ICCP') {
      recordTag(removed, fourcc.trim());
    } else if (fourcc === 'VP8X' && size >= 10) {
      const copy = Buffer.from(chunkSlice);
      // Clear ICCP (0x20), EXIF (0x08), XMP (0x04) feature flags
      copy[8] = copy[8] & ~(0x20 | 0x08 | 0x04);
      chunks.push(copy);
    } else {
      chunks.push(chunkSlice);
    }

    pos += 8 + paddedSize;
  }

  const payload = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(payload.length + 4, 4);
  header.write('WEBP', 8, 'ascii');

  return makeResult(input, Buffer.concat([header, payload]), 'webp', removed);
}

function skipGifSubBlocks(input: Buffer, start: number): number {
  let pos = start;
  while (pos < input.length) {
    const size = input[pos];
    pos += 1;
    if (size === 0) return pos;
    pos += size;
    if (pos > input.length) return -1;
  }
  return -1;
}

function stripGif(input: Buffer): StripResult {
  if (input.length < 14) return makeResult(input, input, 'unknown', []);
  const sig = input.toString('ascii', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') {
    return makeResult(input, input, 'unknown', []);
  }

  const packed = input[10];
  const hasGct = (packed & 0x80) !== 0;
  const gctSize = hasGct ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
  const headerEnd = 13 + gctSize;
  if (headerEnd > input.length) return makeResult(input, input, 'gif', []);

  const out: Buffer[] = [input.subarray(0, headerEnd)];
  const removed: string[] = [];
  let pos = headerEnd;

  while (pos < input.length) {
    const intro = input[pos];
    if (intro === 0x3b) {
      out.push(input.subarray(pos, pos + 1));
      break;
    }

    if (intro === 0x2c) {
      // Image descriptor
      if (pos + 10 > input.length) return makeResult(input, input, 'gif', []);
      const imgPacked = input[pos + 9];
      const hasLct = (imgPacked & 0x80) !== 0;
      const lctSize = hasLct ? 3 * (1 << ((imgPacked & 0x07) + 1)) : 0;
      const lzwStart = pos + 10 + lctSize + 1; // +1 for LZW min code size
      if (lzwStart > input.length) return makeResult(input, input, 'gif', []);
      const next = skipGifSubBlocks(input, lzwStart);
      if (next < 0) return makeResult(input, input, 'gif', []);
      out.push(input.subarray(pos, next));
      pos = next;
      continue;
    }

    if (intro === 0x21) {
      if (pos + 2 > input.length) return makeResult(input, input, 'gif', []);
      const label = input[pos + 1];

      if (label === 0xfe) {
        // Comment Extension
        const next = skipGifSubBlocks(input, pos + 2);
        if (next < 0) return makeResult(input, input, 'gif', []);
        recordTag(removed, 'COMMENT');
        pos = next;
        continue;
      }

      if (label === 0xff) {
        // Application Extension (keep NETSCAPE2.0 / ANIMEXTS1.0 for animation loops)
        if (pos + 3 > input.length) return makeResult(input, input, 'gif', []);
        const blockSize = input[pos + 2];
        const appId =
          pos + 3 + blockSize <= input.length
            ? input.toString('ascii', pos + 3, pos + 3 + blockSize)
            : '';
        const next = skipGifSubBlocks(input, pos + 3 + blockSize);
        if (next < 0) return makeResult(input, input, 'gif', []);
        if (appId === 'NETSCAPE2.0' || appId === 'ANIMEXTS1.0') {
          out.push(input.subarray(pos, next));
        } else {
          recordTag(removed, appId.trim().slice(0, 12) || 'APP_EXT');
        }
        pos = next;
        continue;
      }

      // Graphic Control (0xF9) or Plain Text (0x01)
      const next = skipGifSubBlocks(input, pos + 2);
      if (next < 0) return makeResult(input, input, 'gif', []);
      out.push(input.subarray(pos, next));
      pos = next;
      continue;
    }

    return makeResult(input, input, 'gif', []);
  }

  return makeResult(input, Buffer.concat(out), 'gif', removed);
}

function readSyncSafeInt(buf: Buffer, offset: number): number {
  return (
    ((buf[offset] & 0x7f) << 21) |
    ((buf[offset + 1] & 0x7f) << 14) |
    ((buf[offset + 2] & 0x7f) << 7) |
    (buf[offset + 3] & 0x7f)
  );
}

function stripMp3(input: Buffer): StripResult {
  const removed: string[] = [];
  let start = 0;
  let end = input.length;

  // Strip one or more leading ID3v2 tags
  while (
    start + 10 <= end &&
    input.toString('ascii', start, start + 3) === 'ID3'
  ) {
    const version = input[start + 3];
    const flags = input[start + 5];
    const size = readSyncSafeInt(input, start + 6);
    const hasFooter = (flags & 0x10) !== 0;
    const total = 10 + size + (hasFooter ? 10 : 0);
    if (size < 0 || start + total >= end) break;
    start += total;
    recordTag(removed, `ID3v2.${version}`);
  }

  // Strip leading APEv2 tag header if present
  if (start + 32 <= end && input.toString('ascii', start, start + 8) === 'APETAGEX') {
    const tagSize = input.readUInt32LE(start + 12);
    const flags = input.readUInt32LE(start + 20);
    const hasHeader = (flags & 0x80000000) !== 0;
    const total = tagSize + (hasHeader ? 32 : 0);
    if (tagSize >= 32 && start + total < end) {
      start += total;
      recordTag(removed, 'APEv2');
    }
  }

  // Loop trailing metadata tags (ID3v1, APEv2, Lyrics3)
  let trimmedEnd = true;
  while (trimmedEnd && end - start > 128) {
    trimmedEnd = false;

    // ID3v1 / ID3v1.1 footer (128 bytes starting with 'TAG')
    if (end - 128 >= start && input.toString('ascii', end - 128, end - 125) === 'TAG') {
      end -= 128;
      recordTag(removed, 'ID3v1');
      trimmedEnd = true;
      continue;
    }

    // APEv2 / APEv1 footer (32 bytes ending at `end`)
    if (end - 32 >= start && input.toString('ascii', end - 32, end - 24) === 'APETAGEX') {
      const tagSize = input.readUInt32LE(end - 20);
      const flags = input.readUInt32LE(end - 12);
      const hasHeader = (flags & 0x80000000) !== 0;
      const total = tagSize + (hasHeader ? 32 : 0);
      if (tagSize >= 32 && end - total > start) {
        end -= total;
        recordTag(removed, 'APEv2');
        trimmedEnd = true;
        continue;
      }
    }

    // Lyrics3 v2 footer ('LYRICS200' preceded by 6-digit ASCII size)
    if (end - 15 >= start && input.toString('ascii', end - 9, end) === 'LYRICS200') {
      const lenStr = input.toString('ascii', end - 15, end - 9);
      const lyrLen = Number.parseInt(lenStr, 10);
      if (Number.isFinite(lyrLen) && lyrLen > 0 && end - lyrLen - 15 > start) {
        end -= lyrLen + 15;
        recordTag(removed, 'Lyrics3v2');
        trimmedEnd = true;
        continue;
      }
    }
  }

  if (end - start < 128) {
    return makeResult(input, input, 'mp3', []);
  }

  return makeResult(input, input.subarray(start, end), 'mp3', removed);
}

function stripFlac(input: Buffer): StripResult {
  if (input.length < 42 || input.toString('ascii', 0, 4) !== 'fLaC') {
    return makeResult(input, input, 'unknown', []);
  }

  const keptBlocks: Array<{ type: number; payload: Buffer }> = [];
  const removed: string[] = [];
  let pos = 4;
  let lastSeen = false;

  const blockNames: Record<number, string> = {
    1: 'PADDING',
    2: 'APPLICATION',
    4: 'VORBIS_COMMENT',
    5: 'CUESHEET',
    6: 'PICTURE',
  };

  while (pos + 4 <= input.length) {
    const header = input[pos];
    const isLast = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const length = (input[pos + 1] << 16) | (input[pos + 2] << 8) | input[pos + 3];
    const payloadStart = pos + 4;
    const payloadEnd = payloadStart + length;
    if (payloadEnd > input.length) {
      return makeResult(input, input, 'flac', []);
    }

    if (type === 0 || type === 3) {
      // Keep STREAMINFO (0) and SEEKTABLE (3)
      keptBlocks.push({ type, payload: input.subarray(payloadStart, payloadEnd) });
    } else {
      recordTag(removed, blockNames[type] || `META_${type}`);
    }

    pos = payloadEnd;
    if (isLast) {
      lastSeen = true;
      break;
    }
  }

  if (!lastSeen || keptBlocks.length === 0 || keptBlocks[0].type !== 0) {
    return makeResult(input, input, 'flac', []);
  }

  const parts: Buffer[] = [Buffer.from('fLaC', 'ascii')];
  for (let i = 0; i < keptBlocks.length; i += 1) {
    const b = keptBlocks[i];
    const isLast = i === keptBlocks.length - 1;
    const hdr = Buffer.alloc(4);
    hdr[0] = (isLast ? 0x80 : 0x00) | (b.type & 0x7f);
    hdr[1] = (b.payload.length >>> 16) & 0xff;
    hdr[2] = (b.payload.length >>> 8) & 0xff;
    hdr[3] = b.payload.length & 0xff;
    parts.push(hdr, b.payload);
  }
  parts.push(input.subarray(pos));

  return makeResult(input, Buffer.concat(parts), 'flac', removed);
}

function buildOggCommentPacket(prefix: Buffer): Buffer {
  // Empty vendor string (uint32LE 0) + 0 user comments (uint32LE 0)
  const isVorbis = prefix.length === 7 && prefix[0] === 0x03;
  const tailLen = isVorbis ? 9 : 8; // Vorbis has trailing framing bit 0x01
  const out = Buffer.alloc(prefix.length + tailLen);
  prefix.copy(out, 0);
  if (isVorbis) {
    out[out.length - 1] = 0x01;
  }
  return out;
}

function buildOggSegmentTable(packetLen: number): Buffer {
  const segs: number[] = [];
  let rem = packetLen;
  while (rem >= 255) {
    segs.push(255);
    rem -= 255;
  }
  segs.push(rem);
  return Buffer.from(segs);
}

function stripOgg(input: Buffer): StripResult {
  if (input.length < 64 || input.toString('ascii', 0, 4) !== 'OggS') {
    return makeResult(input, input, 'unknown', []);
  }

  // Locate second Ogg page (usually contains Vorbis/Opus comment header packet)
  const page0Segs = input[26];
  if (27 + page0Segs > input.length) return makeResult(input, input, 'ogg', []);
  let page0DataLen = 0;
  for (let i = 0; i < page0Segs; i += 1) page0DataLen += input[27 + i];
  const page1Start = 27 + page0Segs + page0DataLen;

  if (
    page1Start + 27 > input.length ||
    input.toString('ascii', page1Start, page1Start + 4) !== 'OggS'
  ) {
    return makeResult(input, input, 'ogg', []);
  }

  const page1Segs = input[page1Start + 26];
  if (page1Start + 27 + page1Segs > input.length) {
    return makeResult(input, input, 'ogg', []);
  }

  const segTableStart = page1Start + 27;
  const dataStart = segTableStart + page1Segs;

  // Group packets inside page 1
  const packets: Buffer[] = [];
  let cursor = dataStart;
  let pktLen = 0;
  for (let i = 0; i < page1Segs; i += 1) {
    const lace = input[segTableStart + i];
    pktLen += lace;
    if (lace < 255) {
      if (cursor + pktLen > input.length) return makeResult(input, input, 'ogg', []);
      packets.push(input.subarray(cursor, cursor + pktLen));
      cursor += pktLen;
      pktLen = 0;
    }
  }
  // If header spans across multiple pages, safely skip stripping to avoid corruption
  if (pktLen !== 0 || packets.length === 0) {
    return makeResult(input, input, 'ogg', []);
  }

  const firstPkt = packets[0];
  let prefix: Buffer | null = null;
  let tagName = '';
  if (
    firstPkt.length >= 16 &&
    firstPkt[0] === 0x03 &&
    firstPkt.toString('ascii', 1, 7) === 'vorbis'
  ) {
    prefix = firstPkt.subarray(0, 7);
    tagName = 'VORBIS_COMMENT';
  } else if (
    firstPkt.length >= 16 &&
    firstPkt.toString('ascii', 0, 8) === 'OpusTags'
  ) {
    prefix = firstPkt.subarray(0, 8);
    tagName = 'OpusTags';
  }

  if (!prefix) {
    return makeResult(input, input, 'ogg', []);
  }

  // Only rewrite if metadata packet actually had vendor/comments beyond empty
  const cleanFirstPkt = buildOggCommentPacket(prefix);
  if (cleanFirstPkt.length >= firstPkt.length) {
    return makeResult(input, input, 'ogg', []);
  }

  const newPackets = [cleanFirstPkt, ...packets.slice(1)];
  const newSegTables = newPackets.map((p) => buildOggSegmentTable(p.length));
  const combinedSegTable = Buffer.concat(newSegTables);
  if (combinedSegTable.length > 255) {
    return makeResult(input, input, 'ogg', []);
  }

  const newPageHeader = Buffer.from(input.subarray(page1Start, page1Start + 27));
  newPageHeader.writeUInt32LE(0, 22); // Zero CRC field before calculation
  newPageHeader[26] = combinedSegTable.length;

  const newPage1 = Buffer.concat([newPageHeader, combinedSegTable, ...newPackets]);
  const crc = oggCrc32(newPage1);
  newPage1.writeUInt32LE(crc, 22);

  const cleaned = Buffer.concat([
    input.subarray(0, page1Start),
    newPage1,
    input.subarray(cursor),
  ]);

  return makeResult(input, cleaned, 'ogg', [tagName]);
}

function stripWav(input: Buffer): StripResult {
  if (
    input.length < 16 ||
    input.toString('ascii', 0, 4) !== 'RIFF' ||
    input.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    return makeResult(input, input, 'unknown', []);
  }

  const chunks: Buffer[] = [];
  const removed: string[] = [];
  let pos = 12;

  while (pos + 8 <= input.length) {
    const fourcc = input.toString('ascii', pos, pos + 4);
    const size = input.readUInt32LE(pos + 4);
    const paddedSize = size + (size % 2);
    if (pos + 8 + size > input.length) {
      return makeResult(input, input, 'wav', []);
    }

    if (WAV_KEEP_CHUNKS.has(fourcc)) {
      chunks.push(input.subarray(pos, Math.min(input.length, pos + 8 + paddedSize)));
    } else {
      recordTag(removed, fourcc.trim() || 'META');
    }

    pos += 8 + paddedSize;
  }

  if (chunks.length < 2) {
    return makeResult(input, input, 'wav', []);
  }

  const payload = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(payload.length + 4, 4);
  header.write('WAVE', 8, 'ascii');

  return makeResult(input, Buffer.concat([header, payload]), 'wav', removed);
}

/**
 * Detects file format from magic bytes (falling back to MIME/filename hints)
 * and strips embedded metadata losslessly without re-encoding.
 */
export function stripMediaMetadata(
  input: Buffer,
  contentType = '',
  filename = ''
): StripResult {
  if (input.length >= 3 && input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff) {
    return stripJpeg(input);
  }
  if (input.length >= 8 && input.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return stripPng(input);
  }
  if (
    input.length >= 12 &&
    input.toString('ascii', 0, 4) === 'RIFF' &&
    input.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return stripWebp(input);
  }
  if (
    input.length >= 6 &&
    (input.toString('ascii', 0, 6) === 'GIF87a' || input.toString('ascii', 0, 6) === 'GIF89a')
  ) {
    return stripGif(input);
  }
  if (input.length >= 4 && input.toString('ascii', 0, 4) === 'fLaC') {
    return stripFlac(input);
  }
  if (input.length >= 4 && input.toString('ascii', 0, 4) === 'OggS') {
    return stripOgg(input);
  }
  if (
    input.length >= 12 &&
    input.toString('ascii', 0, 4) === 'RIFF' &&
    input.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return stripWav(input);
  }

  const hint = `${contentType} ${filename}`.toLowerCase();
  const isMp3 =
    hint.includes('mpeg') ||
    hint.includes('mp3') ||
    (input.length >= 3 && input.toString('ascii', 0, 3) === 'ID3') ||
    (input.length >= 2 && input[0] === 0xff && (input[1] & 0xe0) === 0xe0);

  if (isMp3) {
    return stripMp3(input);
  }

  return makeResult(input, input, 'unknown', []);
}
