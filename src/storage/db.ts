/**
 * db.ts — IndexedDB wrapper (idb) untuk Nusantara Transit (SYS-13).
 *
 * Database: 'nusantara-transit' v1, store: saves (keyPath 'slot'), settings (keyPath 'key'),
 * meta (keyPath 'key').
 *
 * localStorage HANYA dipakai untuk:
 *   - 'sessionActive'  (penanda crash recovery)
 *   - 'nt.uiPrefsFallback' (salinan preferensi UI non-kritis ≤ 4 KB bila IndexedDB gagal)
 * Save game / state simulasi TIDAK PERNAH disimpan di localStorage.
 */

import { openDB } from 'idb';
import type { DBSchema, IDBPDatabase } from 'idb';
import { DB_NAME, DB_VERSION, GAME_VERSION, SAVE_SCHEMA_VERSION } from '../engine/balance';
import type { GraphicsQuality } from '../engine/balance';
import { deserializeState } from '../engine/save/deserialize';
import type { DeserializeResult } from '../engine/save/deserialize';
import type { GameState } from '../engine/types';
import { compressText, computeChecksum, decompressToText, verifyChecksum } from './codec';
import type { ChecksumResult } from './codec';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Konstanta slot & kunci
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export const AUTO_SLOTS = ['auto-1', 'auto-2', 'auto-3'] as const;
export const MANUAL_SLOTS = ['slot-1', 'slot-2', 'slot-3', 'slot-4', 'slot-5', 'slot-6'] as const;
export const QUICK_SLOT = 'quick' as const;

export type AutoSlot = (typeof AUTO_SLOTS)[number];
export type ManualSlot = (typeof MANUAL_SLOTS)[number];
export type SaveSlot = AutoSlot | ManualSlot | typeof QUICK_SLOT;
export type SaveKind = 'auto' | 'manual' | 'quick';

export const ALL_SAVE_SLOTS: ReadonlyArray<SaveSlot> = [...AUTO_SLOTS, ...MANUAL_SLOTS, QUICK_SLOT];

export const SESSION_ACTIVE_KEY = 'sessionActive';
export const UI_PREFS_FALLBACK_KEY = 'nt.uiPrefsFallback';
export const UI_PREFS_FALLBACK_MAX_BYTES = 4096;

export const META_KEY_LAST_SLOT = 'lastSlot';
export const META_KEY_INSTALLED_VERSION = 'installedVersion';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Tipe record
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface SaveRecord {
  readonly slot: SaveSlot;
  readonly kind: SaveKind;
  readonly name: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly gameDate: string;
  readonly mode: string;
  readonly difficulty: string;
  readonly playTimeSec: number;
  readonly schemaVersion: number;
  readonly checksum: string;
  readonly sizeBytes: number;
  readonly compressed: boolean;
  readonly blob: Blob;
}

export type SaveSummary = Omit<SaveRecord, 'blob'>;

export interface SettingRecord {
  readonly key: string;
  readonly value: unknown;
}

export interface MetaRecord {
  readonly key: string;
  readonly value: unknown;
}

export interface UiSettings {
  readonly graphicsQuality: GraphicsQuality;
  readonly maxSpeedLimit: number;
  readonly autoSaveEnabled: boolean;
  readonly autoPauseOnHidden: boolean;
  readonly autoResumeOnVisible: boolean;
  readonly language: 'id-ID';
}

export const DEFAULT_UI_SETTINGS: UiSettings = {
  graphicsQuality: 'Rendah',
  maxSpeedLimit: 8,
  autoSaveEnabled: true,
  autoPauseOnHidden: true,
  autoResumeOnVisible: false,
  language: 'id-ID',
};

interface NusantaraDb extends DBSchema {
  saves: {
    key: string;
    value: SaveRecord;
  };
  settings: {
    key: string;
    value: SettingRecord;
  };
  meta: {
    key: string;
    value: MetaRecord;
  };
}

export type NtDatabase = IDBPDatabase<NusantaraDb>;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Koneksi database
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

let dbPromise: Promise<NtDatabase> | null = null;

export function isIndexedDbAvailable(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

export function openDb(): Promise<NtDatabase> {
  if (dbPromise) return dbPromise;
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error('IndexedDB tidak tersedia di browser ini.'));
  }
  dbPromise = openDB<NusantaraDb>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        if (!db.objectStoreNames.contains('saves')) {
          db.createObjectStore('saves', { keyPath: 'slot' });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      }
    },
    blocked() {
      warnDev('[db] Koneksi IndexedDB terblokir oleh tab lain.');
    },
    terminated() {
      dbPromise = null;
    },
  }).catch((error: unknown) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

function warnDev(...args: unknown[]): void {
  if (import.meta.env.DEV) {
    console.warn(...args);
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// localStorage terbatas: penanda sesi & fallback preferensi UI
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Tandai sesi aktif (crash recovery). */
export function markSessionActive(): void {
  try {
    safeLocalStorage()?.setItem(SESSION_ACTIVE_KEY, '1');
  } catch {
    // localStorage tidak tersedia; crash recovery non-aktif.
  }
}

/** Hapus penanda sesi (keluar normal ke Main Menu / beforeunload normal). */
export function clearSessionActive(): void {
  try {
    safeLocalStorage()?.removeItem(SESSION_ACTIVE_KEY);
  } catch {
    // abaikan
  }
}

export function isSessionActive(): boolean {
  try {
    return safeLocalStorage()?.getItem(SESSION_ACTIVE_KEY) === '1';
  } catch {
    return false;
  }
}

function readUiPrefsFallback(): Partial<UiSettings> | null {
  try {
    const raw = safeLocalStorage()?.getItem(UI_PREFS_FALLBACK_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as Partial<UiSettings>;
  } catch {
    return null;
  }
}

function writeUiPrefsFallback(settings: UiSettings): boolean {
  try {
    const raw = JSON.stringify(settings);
    if (new TextEncoder().encode(raw).length > UI_PREFS_FALLBACK_MAX_BYTES) return false;
    safeLocalStorage()?.setItem(UI_PREFS_FALLBACK_KEY, raw);
    return true;
  } catch {
    return false;
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Preferensi UI (settings store + fallback localStorage)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const SETTING_KEYS: ReadonlyArray<keyof UiSettings> = [
  'graphicsQuality',
  'maxSpeedLimit',
  'autoSaveEnabled',
  'autoPauseOnHidden',
  'autoResumeOnVisible',
  'language',
];

function sanitizeSettings(patch: Partial<UiSettings>): UiSettings {
  const base = DEFAULT_UI_SETTINGS;
  const quality = patch.graphicsQuality;
  return {
    graphicsQuality:
      quality === 'Rendah' || quality === 'Sedang' || quality === 'Tinggi'
        ? quality
        : base.graphicsQuality,
    maxSpeedLimit:
      typeof patch.maxSpeedLimit === 'number' && Number.isFinite(patch.maxSpeedLimit)
        ? Math.min(8, Math.max(1, Math.round(patch.maxSpeedLimit)))
        : base.maxSpeedLimit,
    autoSaveEnabled:
      typeof patch.autoSaveEnabled === 'boolean' ? patch.autoSaveEnabled : base.autoSaveEnabled,
    autoPauseOnHidden:
      typeof patch.autoPauseOnHidden === 'boolean' ? patch.autoPauseOnHidden : base.autoPauseOnHidden,
    autoResumeOnVisible:
      typeof patch.autoResumeOnVisible === 'boolean'
        ? patch.autoResumeOnVisible
        : base.autoResumeOnVisible,
    language: 'id-ID',
  };
}

export interface LoadSettingsResult {
  readonly settings: UiSettings;
  readonly storage: 'indexeddb' | 'localstorage-fallback' | 'default';
  readonly warning: string | null;
}

export async function loadUiSettings(): Promise<LoadSettingsResult> {
  try {
    const db = await openDb();
    const records = await db.getAll('settings');
    const values: Partial<UiSettings> = {};
    for (const record of records) {
      if ((SETTING_KEYS as ReadonlyArray<string>).includes(record.key)) {
        (values as Record<string, unknown>)[record.key] = record.value;
      }
    }
    return { settings: sanitizeSettings(values), storage: 'indexeddb', warning: null };
  } catch {
    const fallback = readUiPrefsFallback();
    if (fallback) {
      return {
        settings: sanitizeSettings(fallback),
        storage: 'localstorage-fallback',
        warning: 'IndexedDB tidak tersedia. Preferensi UI memakai salinan fallback lokal.',
      };
    }
    return {
      settings: DEFAULT_UI_SETTINGS,
      storage: 'default',
      warning: 'IndexedDB tidak tersedia. Preferensi UI memakai nilai default.',
    };
  }
}

export async function saveUiSettings(settings: UiSettings): Promise<{ persisted: boolean; fallbackUsed: boolean }> {
  const clean = sanitizeSettings(settings);
  try {
    const db = await openDb();
    const tx = db.transaction('settings', 'readwrite');
    for (const key of SETTING_KEYS) {
      await tx.store.put({ key, value: clean[key] });
    }
    await tx.done;
    return { persisted: true, fallbackUsed: false };
  } catch {
    const ok = writeUiPrefsFallback(clean);
    return { persisted: ok, fallbackUsed: true };
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Meta (lastSlot, installedVersion)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export async function getMetaValue<T = unknown>(key: string): Promise<T | null> {
  try {
    const db = await openDb();
    const record = await db.get('meta', key);
    return record ? (record.value as T) : null;
  } catch {
    return null;
  }
}

export async function setMetaValue(key: string, value: unknown): Promise<void> {
  try {
    const db = await openDb();
    await db.put('meta', { key, value });
  } catch {
    // IndexedDB gagal: meta non-kritis diabaikan.
  }
}

/** Catat versi terpasang saat inisialisasi. */
export async function recordInstalledVersion(): Promise<void> {
  await setMetaValue(META_KEY_INSTALLED_VERSION, GAME_VERSION);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Simpan game
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface SaveInput {
  readonly slot: SaveSlot;
  readonly kind: SaveKind;
  readonly name: string;
  readonly json: string;
  readonly gameDate: string;
  readonly mode: string;
  readonly difficulty: string;
  readonly playTimeSec: number;
  readonly schemaVersion?: number;
  /** Timestamp nyata (ms); diisi pemanggil agar modul ini tetap mudah diuji. */
  readonly nowMs?: number;
  readonly createdAtOverride?: number;
}

async function buildRecord(input: SaveInput): Promise<{ record: SaveRecord; checksum: ChecksumResult }> {
  const checksum = await computeChecksum(input.json);
  const payload = await compressText(input.json);
  const now = input.nowMs ?? Date.now();
  const record: SaveRecord = {
    slot: input.slot,
    kind: input.kind,
    name: input.name,
    createdAt: input.createdAtOverride ?? now,
    updatedAt: now,
    gameDate: input.gameDate,
    mode: input.mode,
    difficulty: input.difficulty,
    playTimeSec: Math.max(0, Math.floor(input.playTimeSec)),
    schemaVersion: input.schemaVersion ?? SAVE_SCHEMA_VERSION,
    checksum: checksum.formatted,
    sizeBytes: payload.sizeBytes,
    compressed: payload.compressed,
    blob: payload.blob,
  };
  return { record, checksum };
}

/** Tulis record ke store 'saves' lalu baca ulang metadata untuk verifikasi. */
export async function saveToSlot(input: SaveInput): Promise<SaveSummary> {
  const db = await openDb();
  const { record } = await buildRecord(input);
  await db.put('saves', record);
  const readBack = await db.get('saves', input.slot);
  if (!readBack) throw new Error('Verifikasi simpan gagal: record tidak ditemukan setelah ditulis.');
  if (readBack.checksum !== record.checksum || readBack.sizeBytes !== record.sizeBytes) {
    throw new Error('Verifikasi simpan gagal: metadata tidak cocok setelah dibaca ulang.');
  }
  await setMetaValue(META_KEY_LAST_SLOT, input.slot);
  return stripBlob(readBack);
}

/**
 * Rotasi autosave dalam SATU transaksi readwrite:
 *   auto-3 ← auto-2 ← auto-1 ← baru (auto-1).
 */
export async function rotateAutosave(input: Omit<SaveInput, 'slot' | 'kind'>): Promise<SaveSummary> {
  const db = await openDb();
  const { record } = await buildRecord({ ...input, slot: 'auto-1', kind: 'auto' });
  const tx = db.transaction('saves', 'readwrite');
  const store = tx.objectStore('saves');
  const [auto1, auto2] = await Promise.all([store.get('auto-1'), store.get('auto-2')]);
  if (auto2) await store.put({ ...auto2, slot: 'auto-3' });
  if (auto1) await store.put({ ...auto1, slot: 'auto-2' });
  await store.put(record);
  await tx.done;
  const readBack = await db.get('saves', 'auto-1');
  if (!readBack || readBack.checksum !== record.checksum) {
    throw new Error('Verifikasi autosave gagal setelah rotasi.');
  }
  await setMetaValue(META_KEY_LAST_SLOT, 'auto-1');
  return stripBlob(readBack);
}

function stripBlob(record: SaveRecord): SaveSummary {
  const { blob: _blob, ...summary } = record;
  return summary;
}

export async function listSaveSummaries(): Promise<SaveSummary[]> {
  const db = await openDb();
  const records = await db.getAll('saves');
  return records.map(stripBlob).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getSaveSummary(slot: SaveSlot): Promise<SaveSummary | null> {
  const db = await openDb();
  const record = await db.get('saves', slot);
  return record ? stripBlob(record) : null;
}

export async function deleteSave(slot: SaveSlot): Promise<void> {
  const db = await openDb();
  await db.delete('saves', slot);
  const last = await getMetaValue<string>(META_KEY_LAST_SLOT);
  if (last === slot) await setMetaValue(META_KEY_LAST_SLOT, null);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Muat game & validasi
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type SlotLoadResult =
  | {
      readonly ok: true;
      readonly state: GameState;
      readonly record: SaveSummary;
      readonly migratedFrom: number | null;
    }
  | {
      readonly ok: false;
      readonly code:
        | 'not-found'
        | 'storage-error'
        | 'decompress-error'
        | 'checksum-mismatch'
        | 'parse-error'
        | 'invalid-envelope'
        | 'schema-too-new'
        | 'migration-failed'
        | 'invariant-failed';
      readonly message: string;
      /** Record tetap disimpan; pemanggil TIDAK boleh menghapus save rusak otomatis. */
      readonly record: SaveSummary | null;
    };

async function loadRecord(db: NtDatabase, slot: SaveSlot): Promise<SaveRecord | undefined> {
  return db.get('saves', slot);
}

/**
 * Muat save dari slot: dekompresi → verifikasi checksum → deserialize (schema/migrasi/invariant).
 * Save yang rusak TIDAK dihapus; hasil gagal membawa `record` untuk ditawarkan pemulihan.
 */
export async function loadSlot(slot: SaveSlot): Promise<SlotLoadResult> {
  let record: SaveRecord | undefined;
  try {
    const db = await openDb();
    record = await loadRecord(db, slot);
  } catch {
    return { ok: false, code: 'storage-error', message: 'IndexedDB tidak dapat diakses.', record: null };
  }
  if (!record) {
    return { ok: false, code: 'not-found', message: `Slot '${slot}' belum berisi save.`, record: null };
  }
  return loadFromRecord(record);
}

/** Validasi & decode satu SaveRecord (dipakai juga oleh tes). */
export async function loadFromRecord(record: SaveRecord): Promise<SlotLoadResult> {
  const summary = stripBlob(record);
  let json: string;
  try {
    json = await decompressToText(record.blob, record.compressed);
  } catch {
    return {
      ok: false,
      code: 'decompress-error',
      message: 'Save tidak dapat didekompresi.',
      record: summary,
    };
  }

  let checksumOk: boolean;
  try {
    checksumOk = await verifyChecksum(json, record.checksum);
  } catch {
    checksumOk = false;
  }
  if (!checksumOk) {
    return {
      ok: false,
      code: 'checksum-mismatch',
      message: 'Checksum save tidak cocok: berkas kemungkinan rusak atau diubah.',
      record: summary,
    };
  }

  const parsed: DeserializeResult = deserializeState(json);
  if (!parsed.ok) {
    return { ok: false, code: parsed.code, message: parsed.message, record: summary };
  }
  return {
    ok: true,
    state: parsed.state,
    record: summary,
    migratedFrom: parsed.migratedFrom,
  };
}

/**
 * Cari autosave valid terbaru (urutan prioritas auto-1 → auto-2 → auto-3).
 * Dipakai untuk pemulihan setelah save rusak atau crash recovery.
 */
export async function findLatestValidAutosave(): Promise<
  | { readonly found: true; readonly slot: AutoSlot; readonly state: GameState; readonly record: SaveSummary }
  | { readonly found: false }
> {
  let db: NtDatabase;
  try {
    db = await openDb();
  } catch {
    return { found: false };
  }
  for (const slot of AUTO_SLOTS) {
    let record: SaveRecord | undefined;
    try {
      record = await loadRecord(db, slot);
    } catch {
      continue;
    }
    if (!record) continue;
    const result = await loadFromRecord(record);
    if (result.ok) {
      return { found: true, slot, state: result.state, record: result.record };
    }
  }
  return { found: false };
}

/** Autosave valid terbaru tanpa pemulihan state (untuk dialog crash recovery). */
export async function latestValidAutosaveSummary(): Promise<{
  readonly slot: AutoSlot;
  readonly record: SaveSummary;
} | null> {
  const found = await findLatestValidAutosave();
  return found.found ? { slot: found.slot, record: found.record } : null;
}
