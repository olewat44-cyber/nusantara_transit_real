/**
 * codec.ts — Checksum (SHA-256 dengan fallback FNV-1a 64-bit) & kompresi gzip.
 * Murni Web API; tidak menyentuh IndexedDB.
 */

export type ChecksumAlgorithm = 'sha256' | 'fnv1a64';

export interface ChecksumResult {
  readonly algorithm: ChecksumAlgorithm;
  readonly hex: string;
  /** Format tersimpan: "<algoritma>:<hex>". */
  readonly formatted: string;
}

const encoder = new TextEncoder();
const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;

/** FNV-1a 64-bit atas byte UTF-8, dikembalikan sebagai 16 digit hex. */
export function fnv1a64Hex(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? encoder.encode(input) : input;
  let hash = FNV_OFFSET_BASIS;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & FNV_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function subtleCrypto(): SubtleCrypto | null {
  const candidate = (globalThis as { crypto?: Crypto }).crypto;
  if (!candidate || typeof candidate.subtle === 'undefined') return null;
  return candidate.subtle;
}

/** SHA-256 hex; null bila Web Crypto tidak tersedia. */
export async function sha256Hex(input: string | Uint8Array): Promise<string | null> {
  const subtle = subtleCrypto();
  if (!subtle) return null;
  try {
    const bytes = typeof input === 'string' ? encoder.encode(input) : input;
    const digest = await subtle.digest('SHA-256', bytes as unknown as BufferSource);
    return toHex(digest);
  } catch {
    return null;
  }
}

/**
 * Hitung checksum teks: SHA-256 bila tersedia, fallback FNV-1a 64-bit.
 * `forceFallback` dipakai pada tes untuk menguji jalur fallback.
 */
export async function computeChecksum(text: string, forceFallback = false): Promise<ChecksumResult> {
  if (!forceFallback) {
    const sha = await sha256Hex(text);
    if (sha !== null) {
      return { algorithm: 'sha256', hex: sha, formatted: `sha256:${sha}` };
    }
  }
  const fnv = fnv1a64Hex(text);
  return { algorithm: 'fnv1a64', hex: fnv, formatted: `fnv1a64:${fnv}` };
}

export function parseChecksum(formatted: string): { algorithm: ChecksumAlgorithm; hex: string } | null {
  const separator = formatted.indexOf(':');
  if (separator <= 0) return null;
  const algorithm = formatted.slice(0, separator);
  const hex = formatted.slice(separator + 1);
  if ((algorithm !== 'sha256' && algorithm !== 'fnv1a64') || !/^[0-9a-f]+$/.test(hex)) return null;
  return { algorithm, hex };
}

/** Verifikasi teks terhadap checksum tersimpan. */
export async function verifyChecksum(text: string, expected: string): Promise<boolean> {
  const parsed = parseChecksum(expected);
  if (!parsed) return false;
  if (parsed.algorithm === 'sha256') {
    const sha = await sha256Hex(text);
    if (sha === null) return false;
    return sha === parsed.hex;
  }
  return fnv1a64Hex(text) === parsed.hex;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// GZIP
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface CompressedPayload {
  readonly blob: Blob;
  readonly compressed: boolean;
  readonly sizeBytes: number;
}

function hasCompressionStream(): boolean {
  return typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
}

/** Kompres teks UTF-8 dengan gzip; fallback raw UTF-8 bila CompressionStream tidak ada. */
export async function compressText(text: string): Promise<CompressedPayload> {
  if (hasCompressionStream()) {
    try {
      const stream = new Blob([encoder.encode(text) as unknown as BlobPart]).stream().pipeThrough(
        new CompressionStream('gzip'),
      );
      const blob = await new Response(stream).blob();
      return { blob, compressed: true, sizeBytes: blob.size };
    } catch {
      // lanjut ke fallback raw
    }
  }
  const blob = new Blob([encoder.encode(text) as unknown as BlobPart], {
    type: 'application/json',
  });
  return { blob, compressed: false, sizeBytes: blob.size };
}

/** Dekompres blob gzip menjadi teks; bila `compressed` false, baca sebagai UTF-8 mentah. */
export async function decompressToText(blob: Blob, compressed: boolean): Promise<string> {
  if (!compressed) return blob.text();
  if (!hasCompressionStream()) {
    throw new Error('DecompressionStream tidak tersedia untuk membaca save terkompresi.');
  }
  const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}
