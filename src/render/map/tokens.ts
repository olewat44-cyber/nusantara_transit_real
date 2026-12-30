/**
 * tokens.ts — Token desain peta Nusantara Transit (peta datar putih-hijau).
 * Hanya berisi konstanta warna/ukuran; tidak mengimpor engine.
 */

export const MAP_COLORS = {
  // Peta dasar
  landBase: '#F7F9F7',
  landAlt: '#FFFFFF',
  gridLine: '#E6ECE6',
  vegetationLight: '#C9E6C4',
  vegetationDark: '#9CCB93',
  water: '#DDEEF5',
  waterOutline: '#C2DCE8',
  road: '#B8BDC2',
  roadCasing: '#FFFFFF',
  urban: '#EDEFEA',
  railExisting: '#5F6B66',
  adminProvince: '#8E9A94',
  adminCity: '#B4BDB8',

  // Token siap pakai tahap berikutnya (rel pemain & LAA)
  playerTrackDouble: '#0F4C81',
  playerTrackSingle: '#3B82C4',
  playerTrackCasing: '#FFFFFF',
  playerTrackConstructing: '#7A8691',
  playerTrackUpgrading: '#E07B00',
  playerTrackDisconnected: '#E0A100',
  previewValid: '#1E9E5A',
  previewInvalid: '#C0392B',
  stationKajj: '#D35400',
  depotFill: '#1F6F5F',
  laaYellow: '#F2A900',
  laaOrange: '#E07B00',
  stationFill: '#0F4C81',
  stationStroke: '#FFFFFF',

  // Overlay zona & UI peta
  zoneFill: '#9CCB93',
  zoneFillCore: '#7FBF77',
  selectionStroke: '#0F4C81',
  waterLabel: '#4C7A8C',
} as const;

export const MAP_WIDTHS = {
  motorway: 2.6,
  trunk: 1.9,
  primary: 1.4,
  secondary: 0.9,
  local: 0.55,
  adminProvince: 1.1,
  adminCity: 0.7,
  railExisting: 1.1,
  waterOutline: 1.0,
} as const;

export const MAP_OPACITY = {
  land: 1,
  urban: 0.85,
  green: 0.9,
  water: 0.95,
  zones: 0.22,
  zonesSelected: 0.45,
  railExisting: 0.75,
} as const;

export const MAP_LAYER_ORDER = [
  'land',
  'urban',
  'green',
  'water',
  'zones',
  'roads-casing',
  'roads',
  'admin',
  'rail_existing',
  'player-tracks',
  'laa',
] as const;

export const MAP_FONT = ['Noto Sans Regular'] as const;
