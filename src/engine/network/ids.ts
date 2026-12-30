/**
 * ids.ts — Counter ID entitas deterministik (`<prefix>-<seq>`), murni.
 * Dipisah agar modul jaringan lain dapat mengalokasikan ID tanpa impor melingkar `network/index`.
 */

export interface IdSeq {
  next: number;
}

export function createIdSeq(start: number): IdSeq {
  return { next: start };
}

/** Alokasikan ID deterministik berurutan: `<prefix>-<seq>`. */
export function allocId(seq: IdSeq, prefix: string): string {
  const value = seq.next;
  seq.next += 1;
  return `${prefix}-${value}`;
}
