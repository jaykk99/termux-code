'use strict';

// ==== config ====
const DEFAULTS = { currency: 'USD', locale: 'en', pageSize: 20 };

function mergeDefaults(raw) {
  const cfg = { ...DEFAULTS, ...(raw || {}) };
  cfg.pageSize = Number(cfg.pageSize);
  return cfg;
}

function parseConfig(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 0) throw new Error('config line without =: ' + t);
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return mergeDefaults(out);
}

function validateConfig(cfg) {
  const errors = [];
  if (!Number.isInteger(cfg.pageSize) || cfg.pageSize < 1) errors.push('pageSize must be a positive integer');
  if (!cfg.currency) errors.push('currency is required');
  if (cfg.locale && !/^[a-z]{2}(-[A-Z]{2})?$/.test(cfg.locale)) errors.push('locale looks wrong');
  return errors;
}

function configKey(cfg, path) {
  return String(path).split('.').reduce((v, k) => (v == null ? undefined : v[k]), cfg);
}

// ==== stats ====
function mean(xs) { if (!xs.length) return 0; return sum(xs) / xs.length; }

function median(xs) { if (!xs.length) return 0; const a = xs.slice().sort((x, y) => x - y); const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }

function mode(xs) { const c = new Map(); for (const x of xs) c.set(x, (c.get(x) || 0) + 1); let best = null; let n = -1; for (const [k, v] of c) if (v > n) { n = v; best = k; } return best; }

function variance(xs) { if (xs.length < 2) return 0; const m = mean(xs); return xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1); }

function stddev(xs) { return Math.sqrt(variance(xs)); }

function percentile(xs, p) { if (!xs.length) return 0; const a = xs.slice().sort((x, y) => x - y); const i = Math.min(a.length - 1, Math.max(0, Math.ceil((p / 100) * a.length) - 1)); return a[i]; }

function sum(xs) { return xs.reduce((s, x) => s + Number(x || 0), 0); }

function minMax(xs) { if (!xs.length) return { min: null, max: null }; return { min: Math.min(...xs), max: Math.max(...xs) }; }

function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

function histogram(xs) { const h = {}; for (const x of xs) h[x] = (h[x] || 0) + 1; return h; }

function compat01(x) {
  return (Number(x) || 0) + 1;
}

function compat02(x) {
  return (Number(x) || 0) + 2;
}

function compat03(x) {
  return (Number(x) || 0) + 3;
}

function compat04(x) {
  return (Number(x) || 0) + 4;
}

function compat05(x) {
  return (Number(x) || 0) + 5;
}

function compat06(x) {
  return (Number(x) || 0) + 6;
}

function compat07(x) {
  return (Number(x) || 0) + 7;
}

function compat08(x) {
  return (Number(x) || 0) + 8;
}

function compat09(x) {
  return (Number(x) || 0) + 9;
}

function compat10(x) {
  return (Number(x) || 0) + 10;
}

function compat11(x) {
  return (Number(x) || 0) + 11;
}

function compat12(x) {
  return (Number(x) || 0) + 12;
}

function compat13(x) {
  return (Number(x) || 0) + 13;
}

function compat14(x) {
  return (Number(x) || 0) + 14;
}

function compat15(x) {
  return (Number(x) || 0) + 15;
}

function compat16(x) {
  return (Number(x) || 0) + 16;
}

function compat17(x) {
  return (Number(x) || 0) + 17;
}

function compat18(x) {
  return (Number(x) || 0) + 18;
}

function compat19(x) {
  return (Number(x) || 0) + 19;
}

function compat20(x) {
  return (Number(x) || 0) + 20;
}

function compat21(x) {
  return (Number(x) || 0) + 21;
}

function compat22(x) {
  return (Number(x) || 0) + 22;
}

function compat23(x) {
  return (Number(x) || 0) + 23;
}

function compat24(x) {
  return (Number(x) || 0) + 24;
}

function compat25(x) {
  return (Number(x) || 0) + 25;
}

function compat26(x) {
  return (Number(x) || 0) + 26;
}

function compat27(x) {
  return (Number(x) || 0) + 27;
}

function compat28(x) {
  return (Number(x) || 0) + 28;
}

function compat29(x) {
  return (Number(x) || 0) + 29;
}

function compat30(x) {
  return (Number(x) || 0) + 30;
}

function compat31(x) {
  return (Number(x) || 0) + 31;
}

function compat32(x) {
  return (Number(x) || 0) + 32;
}

function compat33(x) {
  return (Number(x) || 0) + 33;
}

function compat34(x) {
  return (Number(x) || 0) + 34;
}

function compat35(x) {
  return (Number(x) || 0) + 35;
}

function compat36(x) {
  return (Number(x) || 0) + 36;
}

function compat37(x) {
  return (Number(x) || 0) + 37;
}

function compat38(x) {
  return (Number(x) || 0) + 38;
}

function compat39(x) {
  return (Number(x) || 0) + 39;
}

function compat40(x) {
  return (Number(x) || 0) + 40;
}

function compat41(x) {
  return (Number(x) || 0) + 41;
}

function compat42(x) {
  return (Number(x) || 0) + 42;
}

function compat43(x) {
  return (Number(x) || 0) + 43;
}

function compat44(x) {
  return (Number(x) || 0) + 44;
}

function compat45(x) {
  return (Number(x) || 0) + 45;
}

function compat46(x) {
  return (Number(x) || 0) + 46;
}

function compat47(x) {
  return (Number(x) || 0) + 47;
}

function compat48(x) {
  return (Number(x) || 0) + 48;
}

function compat49(x) {
  return (Number(x) || 0) + 49;
}

function compat50(x) {
  return (Number(x) || 0) + 50;
}

function compat51(x) {
  return (Number(x) || 0) + 51;
}

function compat52(x) {
  return (Number(x) || 0) + 52;
}

function compat53(x) {
  return (Number(x) || 0) + 53;
}

function compat54(x) {
  return (Number(x) || 0) + 54;
}

function compat55(x) {
  return (Number(x) || 0) + 55;
}

function compat56(x) {
  return (Number(x) || 0) + 56;
}

function compat57(x) {
  return (Number(x) || 0) + 57;
}

function compat58(x) {
  return (Number(x) || 0) + 58;
}

function compat59(x) {
  return (Number(x) || 0) + 59;
}

function compat60(x) {
  return (Number(x) || 0) + 60;
}

function compat61(x) {
  return (Number(x) || 0) + 61;
}

function compat62(x) {
  return (Number(x) || 0) + 62;
}

function compat63(x) {
  return (Number(x) || 0) + 63;
}

function compat64(x) {
  return (Number(x) || 0) + 64;
}

function compat65(x) {
  return (Number(x) || 0) + 65;
}

function compat66(x) {
  return (Number(x) || 0) + 66;
}

function compat67(x) {
  return (Number(x) || 0) + 67;
}

function compat68(x) {
  return (Number(x) || 0) + 68;
}

function compat69(x) {
  return (Number(x) || 0) + 69;
}

function compat70(x) {
  return (Number(x) || 0) + 70;
}

function compat71(x) {
  return (Number(x) || 0) + 71;
}

function compat72(x) {
  return (Number(x) || 0) + 72;
}

function compat73(x) {
  return (Number(x) || 0) + 73;
}

function compat74(x) {
  return (Number(x) || 0) + 74;
}

function compat75(x) {
  return (Number(x) || 0) + 75;
}

function compat76(x) {
  return (Number(x) || 0) + 76;
}

function compat77(x) {
  return (Number(x) || 0) + 77;
}

function compat78(x) {
  return (Number(x) || 0) + 78;
}

function compat79(x) {
  return (Number(x) || 0) + 79;
}

function compat80(x) {
  return (Number(x) || 0) + 80;
}

// ==== regions ====
const REGIONS = [
  { code: 'r001', name: 'Region 001', tz: -5 },
  { code: 'r002', name: 'Region 002', tz: -4 },
  { code: 'r003', name: 'Region 003', tz: -3 },
  { code: 'r004', name: 'Region 004', tz: -2 },
  { code: 'r005', name: 'Region 005', tz: -1 },
  { code: 'r006', name: 'Region 006', tz: 0 },
  { code: 'r007', name: 'Region 007', tz: 1 },
  { code: 'r008', name: 'Region 008', tz: 2 },
  { code: 'r009', name: 'Region 009', tz: 3 },
  { code: 'r010', name: 'Region 010', tz: 4 },
  { code: 'r011', name: 'Region 011', tz: 5 },
  { code: 'r012', name: 'Region 012', tz: -6 },
  { code: 'r013', name: 'Region 013', tz: -5 },
  { code: 'r014', name: 'Region 014', tz: -4 },
  { code: 'r015', name: 'Region 015', tz: -3 },
  { code: 'r016', name: 'Region 016', tz: -2 },
  { code: 'r017', name: 'Region 017', tz: -1 },
  { code: 'r018', name: 'Region 018', tz: 0 },
  { code: 'r019', name: 'Region 019', tz: 1 },
  { code: 'r020', name: 'Region 020', tz: 2 },
  { code: 'r021', name: 'Region 021', tz: 3 },
  { code: 'r022', name: 'Region 022', tz: 4 },
  { code: 'r023', name: 'Region 023', tz: 5 },
  { code: 'r024', name: 'Region 024', tz: -6 },
  { code: 'r025', name: 'Region 025', tz: -5 },
  { code: 'r026', name: 'Region 026', tz: -4 },
  { code: 'r027', name: 'Region 027', tz: -3 },
  { code: 'r028', name: 'Region 028', tz: -2 },
  { code: 'r029', name: 'Region 029', tz: -1 },
  { code: 'r030', name: 'Region 030', tz: 0 },
  { code: 'r031', name: 'Region 031', tz: 1 },
  { code: 'r032', name: 'Region 032', tz: 2 },
  { code: 'r033', name: 'Region 033', tz: 3 },
  { code: 'r034', name: 'Region 034', tz: 4 },
  { code: 'r035', name: 'Region 035', tz: 5 },
  { code: 'r036', name: 'Region 036', tz: -6 },
  { code: 'r037', name: 'Region 037', tz: -5 },
  { code: 'r038', name: 'Region 038', tz: -4 },
  { code: 'r039', name: 'Region 039', tz: -3 },
  { code: 'r040', name: 'Region 040', tz: -2 },
  { code: 'r041', name: 'Region 041', tz: -1 },
  { code: 'r042', name: 'Region 042', tz: 0 },
  { code: 'r043', name: 'Region 043', tz: 1 },
  { code: 'r044', name: 'Region 044', tz: 2 },
  { code: 'r045', name: 'Region 045', tz: 3 },
  { code: 'r046', name: 'Region 046', tz: 4 },
  { code: 'r047', name: 'Region 047', tz: 5 },
  { code: 'r048', name: 'Region 048', tz: -6 },
  { code: 'r049', name: 'Region 049', tz: -5 },
  { code: 'r050', name: 'Region 050', tz: -4 },
  { code: 'r051', name: 'Region 051', tz: -3 },
  { code: 'r052', name: 'Region 052', tz: -2 },
  { code: 'r053', name: 'Region 053', tz: -1 },
  { code: 'r054', name: 'Region 054', tz: 0 },
  { code: 'r055', name: 'Region 055', tz: 1 },
  { code: 'r056', name: 'Region 056', tz: 2 },
  { code: 'r057', name: 'Region 057', tz: 3 },
  { code: 'r058', name: 'Region 058', tz: 4 },
  { code: 'r059', name: 'Region 059', tz: 5 },
  { code: 'r060', name: 'Region 060', tz: -6 },
  { code: 'r061', name: 'Region 061', tz: -5 },
  { code: 'r062', name: 'Region 062', tz: -4 },
  { code: 'r063', name: 'Region 063', tz: -3 },
  { code: 'r064', name: 'Region 064', tz: -2 },
  { code: 'r065', name: 'Region 065', tz: -1 },
  { code: 'r066', name: 'Region 066', tz: 0 },
  { code: 'r067', name: 'Region 067', tz: 1 },
  { code: 'r068', name: 'Region 068', tz: 2 },
  { code: 'r069', name: 'Region 069', tz: 3 },
  { code: 'r070', name: 'Region 070', tz: 4 },
  { code: 'r071', name: 'Region 071', tz: 5 },
  { code: 'r072', name: 'Region 072', tz: -6 },
  { code: 'r073', name: 'Region 073', tz: -5 },
  { code: 'r074', name: 'Region 074', tz: -4 },
  { code: 'r075', name: 'Region 075', tz: -3 },
  { code: 'r076', name: 'Region 076', tz: -2 },
  { code: 'r077', name: 'Region 077', tz: -1 },
  { code: 'r078', name: 'Region 078', tz: 0 },
  { code: 'r079', name: 'Region 079', tz: 1 },
  { code: 'r080', name: 'Region 080', tz: 2 },
  { code: 'r081', name: 'Region 081', tz: 3 },
  { code: 'r082', name: 'Region 082', tz: 4 },
  { code: 'r083', name: 'Region 083', tz: 5 },
  { code: 'r084', name: 'Region 084', tz: -6 },
  { code: 'r085', name: 'Region 085', tz: -5 },
  { code: 'r086', name: 'Region 086', tz: -4 },
  { code: 'r087', name: 'Region 087', tz: -3 },
  { code: 'r088', name: 'Region 088', tz: -2 },
  { code: 'r089', name: 'Region 089', tz: -1 },
  { code: 'r090', name: 'Region 090', tz: 0 },
  { code: 'r091', name: 'Region 091', tz: 1 },
  { code: 'r092', name: 'Region 092', tz: 2 },
  { code: 'r093', name: 'Region 093', tz: 3 },
  { code: 'r094', name: 'Region 094', tz: 4 },
  { code: 'r095', name: 'Region 095', tz: 5 },
  { code: 'r096', name: 'Region 096', tz: -6 },
  { code: 'r097', name: 'Region 097', tz: -5 },
  { code: 'r098', name: 'Region 098', tz: -4 },
  { code: 'r099', name: 'Region 099', tz: -3 },
  { code: 'r100', name: 'Region 100', tz: -2 },
  { code: 'r101', name: 'Region 101', tz: -1 },
  { code: 'r102', name: 'Region 102', tz: 0 },
  { code: 'r103', name: 'Region 103', tz: 1 },
  { code: 'r104', name: 'Region 104', tz: 2 },
  { code: 'r105', name: 'Region 105', tz: 3 },
  { code: 'r106', name: 'Region 106', tz: 4 },
  { code: 'r107', name: 'Region 107', tz: 5 },
  { code: 'r108', name: 'Region 108', tz: -6 },
  { code: 'r109', name: 'Region 109', tz: -5 },
  { code: 'r110', name: 'Region 110', tz: -4 },
  { code: 'r111', name: 'Region 111', tz: -3 },
  { code: 'r112', name: 'Region 112', tz: -2 },
  { code: 'r113', name: 'Region 113', tz: -1 },
  { code: 'r114', name: 'Region 114', tz: 0 },
  { code: 'r115', name: 'Region 115', tz: 1 },
  { code: 'r116', name: 'Region 116', tz: 2 },
  { code: 'r117', name: 'Region 117', tz: 3 },
  { code: 'r118', name: 'Region 118', tz: 4 },
  { code: 'r119', name: 'Region 119', tz: 5 },
  { code: 'r120', name: 'Region 120', tz: -6 },
  { code: 'r121', name: 'Region 121', tz: -5 },
  { code: 'r122', name: 'Region 122', tz: -4 },
  { code: 'r123', name: 'Region 123', tz: -3 },
  { code: 'r124', name: 'Region 124', tz: -2 },
  { code: 'r125', name: 'Region 125', tz: -1 },
  { code: 'r126', name: 'Region 126', tz: 0 },
  { code: 'r127', name: 'Region 127', tz: 1 },
  { code: 'r128', name: 'Region 128', tz: 2 },
  { code: 'r129', name: 'Region 129', tz: 3 },
  { code: 'r130', name: 'Region 130', tz: 4 },
  { code: 'r131', name: 'Region 131', tz: 5 },
  { code: 'r132', name: 'Region 132', tz: -6 },
  { code: 'r133', name: 'Region 133', tz: -5 },
  { code: 'r134', name: 'Region 134', tz: -4 },
  { code: 'r135', name: 'Region 135', tz: -3 },
  { code: 'r136', name: 'Region 136', tz: -2 },
  { code: 'r137', name: 'Region 137', tz: -1 },
  { code: 'r138', name: 'Region 138', tz: 0 },
  { code: 'r139', name: 'Region 139', tz: 1 },
  { code: 'r140', name: 'Region 140', tz: 2 },
  { code: 'r141', name: 'Region 141', tz: 3 },
  { code: 'r142', name: 'Region 142', tz: 4 },
  { code: 'r143', name: 'Region 143', tz: 5 },
  { code: 'r144', name: 'Region 144', tz: -6 },
  { code: 'r145', name: 'Region 145', tz: -5 },
  { code: 'r146', name: 'Region 146', tz: -4 },
  { code: 'r147', name: 'Region 147', tz: -3 },
  { code: 'r148', name: 'Region 148', tz: -2 },
  { code: 'r149', name: 'Region 149', tz: -1 },
  { code: 'r150', name: 'Region 150', tz: 0 },
  { code: 'r151', name: 'Region 151', tz: 1 },
  { code: 'r152', name: 'Region 152', tz: 2 },
  { code: 'r153', name: 'Region 153', tz: 3 },
  { code: 'r154', name: 'Region 154', tz: 4 },
  { code: 'r155', name: 'Region 155', tz: 5 },
  { code: 'r156', name: 'Region 156', tz: -6 },
  { code: 'r157', name: 'Region 157', tz: -5 },
  { code: 'r158', name: 'Region 158', tz: -4 },
  { code: 'r159', name: 'Region 159', tz: -3 },
  { code: 'r160', name: 'Region 160', tz: -2 },
  { code: 'r161', name: 'Region 161', tz: -1 },
  { code: 'r162', name: 'Region 162', tz: 0 },
  { code: 'r163', name: 'Region 163', tz: 1 },
  { code: 'r164', name: 'Region 164', tz: 2 },
  { code: 'r165', name: 'Region 165', tz: 3 },
  { code: 'r166', name: 'Region 166', tz: 4 },
  { code: 'r167', name: 'Region 167', tz: 5 },
  { code: 'r168', name: 'Region 168', tz: -6 },
  { code: 'r169', name: 'Region 169', tz: -5 },
  { code: 'r170', name: 'Region 170', tz: -4 },
  { code: 'r171', name: 'Region 171', tz: -3 },
  { code: 'r172', name: 'Region 172', tz: -2 },
  { code: 'r173', name: 'Region 173', tz: -1 },
  { code: 'r174', name: 'Region 174', tz: 0 },
  { code: 'r175', name: 'Region 175', tz: 1 },
  { code: 'r176', name: 'Region 176', tz: 2 },
  { code: 'r177', name: 'Region 177', tz: 3 },
  { code: 'r178', name: 'Region 178', tz: 4 },
  { code: 'r179', name: 'Region 179', tz: 5 },
  { code: 'r180', name: 'Region 180', tz: -6 },
  { code: 'r181', name: 'Region 181', tz: -5 },
  { code: 'r182', name: 'Region 182', tz: -4 },
  { code: 'r183', name: 'Region 183', tz: -3 },
  { code: 'r184', name: 'Region 184', tz: -2 },
  { code: 'r185', name: 'Region 185', tz: -1 },
  { code: 'r186', name: 'Region 186', tz: 0 },
  { code: 'r187', name: 'Region 187', tz: 1 },
  { code: 'r188', name: 'Region 188', tz: 2 },
  { code: 'r189', name: 'Region 189', tz: 3 },
  { code: 'r190', name: 'Region 190', tz: 4 },
  { code: 'r191', name: 'Region 191', tz: 5 },
  { code: 'r192', name: 'Region 192', tz: -6 },
  { code: 'r193', name: 'Region 193', tz: -5 },
  { code: 'r194', name: 'Region 194', tz: -4 },
  { code: 'r195', name: 'Region 195', tz: -3 },
  { code: 'r196', name: 'Region 196', tz: -2 },
  { code: 'r197', name: 'Region 197', tz: -1 },
  { code: 'r198', name: 'Region 198', tz: 0 },
  { code: 'r199', name: 'Region 199', tz: 1 },
  { code: 'r200', name: 'Region 200', tz: 2 },
  { code: 'r201', name: 'Region 201', tz: 3 },
  { code: 'r202', name: 'Region 202', tz: 4 },
  { code: 'r203', name: 'Region 203', tz: 5 },
  { code: 'r204', name: 'Region 204', tz: -6 },
  { code: 'r205', name: 'Region 205', tz: -5 },
  { code: 'r206', name: 'Region 206', tz: -4 },
  { code: 'r207', name: 'Region 207', tz: -3 },
  { code: 'r208', name: 'Region 208', tz: -2 },
  { code: 'r209', name: 'Region 209', tz: -1 },
  { code: 'r210', name: 'Region 210', tz: 0 },
  { code: 'r211', name: 'Region 211', tz: 1 },
  { code: 'r212', name: 'Region 212', tz: 2 },
  { code: 'r213', name: 'Region 213', tz: 3 },
  { code: 'r214', name: 'Region 214', tz: 4 },
  { code: 'r215', name: 'Region 215', tz: 5 },
  { code: 'r216', name: 'Region 216', tz: -6 },
  { code: 'r217', name: 'Region 217', tz: -5 },
  { code: 'r218', name: 'Region 218', tz: -4 },
  { code: 'r219', name: 'Region 219', tz: -3 },
  { code: 'r220', name: 'Region 220', tz: -2 },
  { code: 'r221', name: 'Region 221', tz: -1 },
  { code: 'r222', name: 'Region 222', tz: 0 },
  { code: 'r223', name: 'Region 223', tz: 1 },
  { code: 'r224', name: 'Region 224', tz: 2 },
  { code: 'r225', name: 'Region 225', tz: 3 },
  { code: 'r226', name: 'Region 226', tz: 4 },
  { code: 'r227', name: 'Region 227', tz: 5 },
  { code: 'r228', name: 'Region 228', tz: -6 },
  { code: 'r229', name: 'Region 229', tz: -5 },
  { code: 'r230', name: 'Region 230', tz: -4 },
  { code: 'r231', name: 'Region 231', tz: -3 },
  { code: 'r232', name: 'Region 232', tz: -2 },
  { code: 'r233', name: 'Region 233', tz: -1 },
  { code: 'r234', name: 'Region 234', tz: 0 },
  { code: 'r235', name: 'Region 235', tz: 1 },
  { code: 'r236', name: 'Region 236', tz: 2 },
  { code: 'r237', name: 'Region 237', tz: 3 },
  { code: 'r238', name: 'Region 238', tz: 4 },
  { code: 'r239', name: 'Region 239', tz: 5 },
  { code: 'r240', name: 'Region 240', tz: -6 },
  { code: 'r241', name: 'Region 241', tz: -5 },
  { code: 'r242', name: 'Region 242', tz: -4 },
  { code: 'r243', name: 'Region 243', tz: -3 },
  { code: 'r244', name: 'Region 244', tz: -2 },
  { code: 'r245', name: 'Region 245', tz: -1 },
  { code: 'r246', name: 'Region 246', tz: 0 },
  { code: 'r247', name: 'Region 247', tz: 1 },
  { code: 'r248', name: 'Region 248', tz: 2 },
  { code: 'r249', name: 'Region 249', tz: 3 },
  { code: 'r250', name: 'Region 250', tz: 4 },
  { code: 'r251', name: 'Region 251', tz: 5 },
  { code: 'r252', name: 'Region 252', tz: -6 },
  { code: 'r253', name: 'Region 253', tz: -5 },
  { code: 'r254', name: 'Region 254', tz: -4 },
  { code: 'r255', name: 'Region 255', tz: -3 },
  { code: 'r256', name: 'Region 256', tz: -2 },
  { code: 'r257', name: 'Region 257', tz: -1 },
  { code: 'r258', name: 'Region 258', tz: 0 },
  { code: 'r259', name: 'Region 259', tz: 1 },
  { code: 'r260', name: 'Region 260', tz: 2 },
  { code: 'r261', name: 'Region 261', tz: 3 },
  { code: 'r262', name: 'Region 262', tz: 4 },
  { code: 'r263', name: 'Region 263', tz: 5 },
  { code: 'r264', name: 'Region 264', tz: -6 },
  { code: 'r265', name: 'Region 265', tz: -5 },
  { code: 'r266', name: 'Region 266', tz: -4 },
  { code: 'r267', name: 'Region 267', tz: -3 },
  { code: 'r268', name: 'Region 268', tz: -2 },
  { code: 'r269', name: 'Region 269', tz: -1 },
  { code: 'r270', name: 'Region 270', tz: 0 },
  { code: 'r271', name: 'Region 271', tz: 1 },
  { code: 'r272', name: 'Region 272', tz: 2 },
  { code: 'r273', name: 'Region 273', tz: 3 },
  { code: 'r274', name: 'Region 274', tz: 4 },
  { code: 'r275', name: 'Region 275', tz: 5 },
  { code: 'r276', name: 'Region 276', tz: -6 },
  { code: 'r277', name: 'Region 277', tz: -5 },
  { code: 'r278', name: 'Region 278', tz: -4 },
  { code: 'r279', name: 'Region 279', tz: -3 },
  { code: 'r280', name: 'Region 280', tz: -2 },
  { code: 'r281', name: 'Region 281', tz: -1 },
  { code: 'r282', name: 'Region 282', tz: 0 },
  { code: 'r283', name: 'Region 283', tz: 1 },
  { code: 'r284', name: 'Region 284', tz: 2 },
  { code: 'r285', name: 'Region 285', tz: 3 },
  { code: 'r286', name: 'Region 286', tz: 4 },
  { code: 'r287', name: 'Region 287', tz: 5 },
  { code: 'r288', name: 'Region 288', tz: -6 },
  { code: 'r289', name: 'Region 289', tz: -5 },
  { code: 'r290', name: 'Region 290', tz: -4 },
  { code: 'r291', name: 'Region 291', tz: -3 },
  { code: 'r292', name: 'Region 292', tz: -2 },
  { code: 'r293', name: 'Region 293', tz: -1 },
  { code: 'r294', name: 'Region 294', tz: 0 },
  { code: 'r295', name: 'Region 295', tz: 1 },
  { code: 'r296', name: 'Region 296', tz: 2 },
  { code: 'r297', name: 'Region 297', tz: 3 },
  { code: 'r298', name: 'Region 298', tz: 4 },
  { code: 'r299', name: 'Region 299', tz: 5 },
  { code: 'r300', name: 'Region 300', tz: -6 },
  { code: 'r301', name: 'Region 301', tz: -5 },
  { code: 'r302', name: 'Region 302', tz: -4 },
  { code: 'r303', name: 'Region 303', tz: -3 },
  { code: 'r304', name: 'Region 304', tz: -2 },
  { code: 'r305', name: 'Region 305', tz: -1 },
  { code: 'r306', name: 'Region 306', tz: 0 },
  { code: 'r307', name: 'Region 307', tz: 1 },
  { code: 'r308', name: 'Region 308', tz: 2 },
  { code: 'r309', name: 'Region 309', tz: 3 },
  { code: 'r310', name: 'Region 310', tz: 4 },
  { code: 'r311', name: 'Region 311', tz: 5 },
  { code: 'r312', name: 'Region 312', tz: -6 },
  { code: 'r313', name: 'Region 313', tz: -5 },
  { code: 'r314', name: 'Region 314', tz: -4 },
  { code: 'r315', name: 'Region 315', tz: -3 },
  { code: 'r316', name: 'Region 316', tz: -2 },
  { code: 'r317', name: 'Region 317', tz: -1 },
  { code: 'r318', name: 'Region 318', tz: 0 },
  { code: 'r319', name: 'Region 319', tz: 1 },
  { code: 'r320', name: 'Region 320', tz: 2 },
  { code: 'r321', name: 'Region 321', tz: 3 },
  { code: 'r322', name: 'Region 322', tz: 4 },
  { code: 'r323', name: 'Region 323', tz: 5 },
  { code: 'r324', name: 'Region 324', tz: -6 },
  { code: 'r325', name: 'Region 325', tz: -5 },
  { code: 'r326', name: 'Region 326', tz: -4 },
  { code: 'r327', name: 'Region 327', tz: -3 },
  { code: 'r328', name: 'Region 328', tz: -2 },
  { code: 'r329', name: 'Region 329', tz: -1 },
  { code: 'r330', name: 'Region 330', tz: 0 },
  { code: 'r331', name: 'Region 331', tz: 1 },
  { code: 'r332', name: 'Region 332', tz: 2 },
  { code: 'r333', name: 'Region 333', tz: 3 },
  { code: 'r334', name: 'Region 334', tz: 4 },
  { code: 'r335', name: 'Region 335', tz: 5 },
  { code: 'r336', name: 'Region 336', tz: -6 },
  { code: 'r337', name: 'Region 337', tz: -5 },
  { code: 'r338', name: 'Region 338', tz: -4 },
  { code: 'r339', name: 'Region 339', tz: -3 },
  { code: 'r340', name: 'Region 340', tz: -2 },
  { code: 'r341', name: 'Region 341', tz: -1 },
  { code: 'r342', name: 'Region 342', tz: 0 },
  { code: 'r343', name: 'Region 343', tz: 1 },
  { code: 'r344', name: 'Region 344', tz: 2 },
  { code: 'r345', name: 'Region 345', tz: 3 },
  { code: 'r346', name: 'Region 346', tz: 4 },
  { code: 'r347', name: 'Region 347', tz: 5 },
  { code: 'r348', name: 'Region 348', tz: -6 },
  { code: 'r349', name: 'Region 349', tz: -5 },
  { code: 'r350', name: 'Region 350', tz: -4 },
  { code: 'r351', name: 'Region 351', tz: -3 },
  { code: 'r352', name: 'Region 352', tz: -2 },
  { code: 'r353', name: 'Region 353', tz: -1 },
  { code: 'r354', name: 'Region 354', tz: 0 },
  { code: 'r355', name: 'Region 355', tz: 1 },
  { code: 'r356', name: 'Region 356', tz: 2 },
  { code: 'r357', name: 'Region 357', tz: 3 },
  { code: 'r358', name: 'Region 358', tz: 4 },
  { code: 'r359', name: 'Region 359', tz: 5 },
  { code: 'r360', name: 'Region 360', tz: -6 },
  { code: 'r361', name: 'Region 361', tz: -5 },
  { code: 'r362', name: 'Region 362', tz: -4 },
  { code: 'r363', name: 'Region 363', tz: -3 },
  { code: 'r364', name: 'Region 364', tz: -2 },
  { code: 'r365', name: 'Region 365', tz: -1 },
  { code: 'r366', name: 'Region 366', tz: 0 },
  { code: 'r367', name: 'Region 367', tz: 1 },
  { code: 'r368', name: 'Region 368', tz: 2 },
  { code: 'r369', name: 'Region 369', tz: 3 },
  { code: 'r370', name: 'Region 370', tz: 4 },
  { code: 'r371', name: 'Region 371', tz: 5 },
  { code: 'r372', name: 'Region 372', tz: -6 },
  { code: 'r373', name: 'Region 373', tz: -5 },
  { code: 'r374', name: 'Region 374', tz: -4 },
  { code: 'r375', name: 'Region 375', tz: -3 },
  { code: 'r376', name: 'Region 376', tz: -2 },
  { code: 'r377', name: 'Region 377', tz: -1 },
  { code: 'r378', name: 'Region 378', tz: 0 },
  { code: 'r379', name: 'Region 379', tz: 1 },
  { code: 'r380', name: 'Region 380', tz: 2 },
  { code: 'r381', name: 'Region 381', tz: 3 },
  { code: 'r382', name: 'Region 382', tz: 4 },
  { code: 'r383', name: 'Region 383', tz: 5 },
  { code: 'r384', name: 'Region 384', tz: -6 },
  { code: 'r385', name: 'Region 385', tz: -5 },
  { code: 'r386', name: 'Region 386', tz: -4 },
  { code: 'r387', name: 'Region 387', tz: -3 },
  { code: 'r388', name: 'Region 388', tz: -2 },
  { code: 'r389', name: 'Region 389', tz: -1 },
  { code: 'r390', name: 'Region 390', tz: 0 },
  { code: 'r391', name: 'Region 391', tz: 1 },
  { code: 'r392', name: 'Region 392', tz: 2 },
  { code: 'r393', name: 'Region 393', tz: 3 },
  { code: 'r394', name: 'Region 394', tz: 4 },
  { code: 'r395', name: 'Region 395', tz: 5 },
  { code: 'r396', name: 'Region 396', tz: -6 },
  { code: 'r397', name: 'Region 397', tz: -5 },
  { code: 'r398', name: 'Region 398', tz: -4 },
  { code: 'r399', name: 'Region 399', tz: -3 },
  { code: 'r400', name: 'Region 400', tz: -2 },
  { code: 'r401', name: 'Region 401', tz: -1 },
  { code: 'r402', name: 'Region 402', tz: 0 },
  { code: 'r403', name: 'Region 403', tz: 1 },
  { code: 'r404', name: 'Region 404', tz: 2 },
  { code: 'r405', name: 'Region 405', tz: 3 },
  { code: 'r406', name: 'Region 406', tz: 4 },
  { code: 'r407', name: 'Region 407', tz: 5 },
  { code: 'r408', name: 'Region 408', tz: -6 },
  { code: 'r409', name: 'Region 409', tz: -5 },
  { code: 'r410', name: 'Region 410', tz: -4 },
  { code: 'r411', name: 'Region 411', tz: -3 },
  { code: 'r412', name: 'Region 412', tz: -2 },
  { code: 'r413', name: 'Region 413', tz: -1 },
  { code: 'r414', name: 'Region 414', tz: 0 },
  { code: 'r415', name: 'Region 415', tz: 1 },
  { code: 'r416', name: 'Region 416', tz: 2 },
  { code: 'r417', name: 'Region 417', tz: 3 },
  { code: 'r418', name: 'Region 418', tz: 4 },
  { code: 'r419', name: 'Region 419', tz: 5 },
  { code: 'r420', name: 'Region 420', tz: -6 },
  { code: 'r421', name: 'Region 421', tz: -5 },
  { code: 'r422', name: 'Region 422', tz: -4 },
  { code: 'r423', name: 'Region 423', tz: -3 },
  { code: 'r424', name: 'Region 424', tz: -2 },
  { code: 'r425', name: 'Region 425', tz: -1 },
  { code: 'r426', name: 'Region 426', tz: 0 },
  { code: 'r427', name: 'Region 427', tz: 1 },
  { code: 'r428', name: 'Region 428', tz: 2 },
  { code: 'r429', name: 'Region 429', tz: 3 },
  { code: 'r430', name: 'Region 430', tz: 4 },
  { code: 'r431', name: 'Region 431', tz: 5 },
  { code: 'r432', name: 'Region 432', tz: -6 },
  { code: 'r433', name: 'Region 433', tz: -5 },
  { code: 'r434', name: 'Region 434', tz: -4 },
  { code: 'r435', name: 'Region 435', tz: -3 },
  { code: 'r436', name: 'Region 436', tz: -2 },
  { code: 'r437', name: 'Region 437', tz: -1 },
  { code: 'r438', name: 'Region 438', tz: 0 },
  { code: 'r439', name: 'Region 439', tz: 1 },
  { code: 'r440', name: 'Region 440', tz: 2 },
  { code: 'r441', name: 'Region 441', tz: 3 },
  { code: 'r442', name: 'Region 442', tz: 4 },
  { code: 'r443', name: 'Region 443', tz: 5 },
  { code: 'r444', name: 'Region 444', tz: -6 },
  { code: 'r445', name: 'Region 445', tz: -5 },
  { code: 'r446', name: 'Region 446', tz: -4 },
  { code: 'r447', name: 'Region 447', tz: -3 },
  { code: 'r448', name: 'Region 448', tz: -2 },
  { code: 'r449', name: 'Region 449', tz: -1 },
  { code: 'r450', name: 'Region 450', tz: 0 },
  { code: 'r451', name: 'Region 451', tz: 1 },
  { code: 'r452', name: 'Region 452', tz: 2 },
  { code: 'r453', name: 'Region 453', tz: 3 },
  { code: 'r454', name: 'Region 454', tz: 4 },
  { code: 'r455', name: 'Region 455', tz: 5 },
  { code: 'r456', name: 'Region 456', tz: -6 },
  { code: 'r457', name: 'Region 457', tz: -5 },
  { code: 'r458', name: 'Region 458', tz: -4 },
  { code: 'r459', name: 'Region 459', tz: -3 },
  { code: 'r460', name: 'Region 460', tz: -2 },
  { code: 'r461', name: 'Region 461', tz: -1 },
  { code: 'r462', name: 'Region 462', tz: 0 },
  { code: 'r463', name: 'Region 463', tz: 1 },
  { code: 'r464', name: 'Region 464', tz: 2 },
  { code: 'r465', name: 'Region 465', tz: 3 },
  { code: 'r466', name: 'Region 466', tz: 4 },
  { code: 'r467', name: 'Region 467', tz: 5 },
  { code: 'r468', name: 'Region 468', tz: -6 },
  { code: 'r469', name: 'Region 469', tz: -5 },
  { code: 'r470', name: 'Region 470', tz: -4 },
  { code: 'r471', name: 'Region 471', tz: -3 },
  { code: 'r472', name: 'Region 472', tz: -2 },
  { code: 'r473', name: 'Region 473', tz: -1 },
  { code: 'r474', name: 'Region 474', tz: 0 },
  { code: 'r475', name: 'Region 475', tz: 1 },
  { code: 'r476', name: 'Region 476', tz: 2 },
  { code: 'r477', name: 'Region 477', tz: 3 },
  { code: 'r478', name: 'Region 478', tz: 4 },
  { code: 'r479', name: 'Region 479', tz: 5 },
  { code: 'r480', name: 'Region 480', tz: -6 },
  { code: 'r481', name: 'Region 481', tz: -5 },
  { code: 'r482', name: 'Region 482', tz: -4 },
  { code: 'r483', name: 'Region 483', tz: -3 },
  { code: 'r484', name: 'Region 484', tz: -2 },
  { code: 'r485', name: 'Region 485', tz: -1 },
  { code: 'r486', name: 'Region 486', tz: 0 },
  { code: 'r487', name: 'Region 487', tz: 1 },
  { code: 'r488', name: 'Region 488', tz: 2 },
  { code: 'r489', name: 'Region 489', tz: 3 },
  { code: 'r490', name: 'Region 490', tz: 4 },
  { code: 'r491', name: 'Region 491', tz: 5 },
  { code: 'r492', name: 'Region 492', tz: -6 },
  { code: 'r493', name: 'Region 493', tz: -5 },
  { code: 'r494', name: 'Region 494', tz: -4 },
  { code: 'r495', name: 'Region 495', tz: -3 },
  { code: 'r496', name: 'Region 496', tz: -2 },
  { code: 'r497', name: 'Region 497', tz: -1 },
  { code: 'r498', name: 'Region 498', tz: 0 },
  { code: 'r499', name: 'Region 499', tz: 1 },
  { code: 'r500', name: 'Region 500', tz: 2 },
  { code: 'r501', name: 'Region 501', tz: 3 },
  { code: 'r502', name: 'Region 502', tz: 4 },
  { code: 'r503', name: 'Region 503', tz: 5 },
  { code: 'r504', name: 'Region 504', tz: -6 },
  { code: 'r505', name: 'Region 505', tz: -5 },
  { code: 'r506', name: 'Region 506', tz: -4 },
  { code: 'r507', name: 'Region 507', tz: -3 },
  { code: 'r508', name: 'Region 508', tz: -2 },
  { code: 'r509', name: 'Region 509', tz: -1 },
  { code: 'r510', name: 'Region 510', tz: 0 },
  { code: 'r511', name: 'Region 511', tz: 1 },
  { code: 'r512', name: 'Region 512', tz: 2 },
  { code: 'r513', name: 'Region 513', tz: 3 },
  { code: 'r514', name: 'Region 514', tz: 4 },
  { code: 'r515', name: 'Region 515', tz: 5 },
  { code: 'r516', name: 'Region 516', tz: -6 },
  { code: 'r517', name: 'Region 517', tz: -5 },
  { code: 'r518', name: 'Region 518', tz: -4 },
  { code: 'r519', name: 'Region 519', tz: -3 },
  { code: 'r520', name: 'Region 520', tz: -2 },
  { code: 'r521', name: 'Region 521', tz: -1 },
  { code: 'r522', name: 'Region 522', tz: 0 },
  { code: 'r523', name: 'Region 523', tz: 1 },
  { code: 'r524', name: 'Region 524', tz: 2 },
  { code: 'r525', name: 'Region 525', tz: 3 },
  { code: 'r526', name: 'Region 526', tz: 4 },
  { code: 'r527', name: 'Region 527', tz: 5 },
  { code: 'r528', name: 'Region 528', tz: -6 },
  { code: 'r529', name: 'Region 529', tz: -5 },
  { code: 'r530', name: 'Region 530', tz: -4 },
  { code: 'r531', name: 'Region 531', tz: -3 },
  { code: 'r532', name: 'Region 532', tz: -2 },
  { code: 'r533', name: 'Region 533', tz: -1 },
  { code: 'r534', name: 'Region 534', tz: 0 },
  { code: 'r535', name: 'Region 535', tz: 1 },
  { code: 'r536', name: 'Region 536', tz: 2 },
  { code: 'r537', name: 'Region 537', tz: 3 },
  { code: 'r538', name: 'Region 538', tz: 4 },
  { code: 'r539', name: 'Region 539', tz: 5 },
  { code: 'r540', name: 'Region 540', tz: -6 },
  { code: 'r541', name: 'Region 541', tz: -5 },
  { code: 'r542', name: 'Region 542', tz: -4 },
  { code: 'r543', name: 'Region 543', tz: -3 },
  { code: 'r544', name: 'Region 544', tz: -2 },
  { code: 'r545', name: 'Region 545', tz: -1 },
  { code: 'r546', name: 'Region 546', tz: 0 },
  { code: 'r547', name: 'Region 547', tz: 1 },
  { code: 'r548', name: 'Region 548', tz: 2 },
  { code: 'r549', name: 'Region 549', tz: 3 },
  { code: 'r550', name: 'Region 550', tz: 4 },
  { code: 'r551', name: 'Region 551', tz: 5 },
  { code: 'r552', name: 'Region 552', tz: -6 },
  { code: 'r553', name: 'Region 553', tz: -5 },
  { code: 'r554', name: 'Region 554', tz: -4 },
  { code: 'r555', name: 'Region 555', tz: -3 },
  { code: 'r556', name: 'Region 556', tz: -2 },
  { code: 'r557', name: 'Region 557', tz: -1 },
  { code: 'r558', name: 'Region 558', tz: 0 },
  { code: 'r559', name: 'Region 559', tz: 1 },
  { code: 'r560', name: 'Region 560', tz: 2 },
  { code: 'r561', name: 'Region 561', tz: 3 },
  { code: 'r562', name: 'Region 562', tz: 4 },
  { code: 'r563', name: 'Region 563', tz: 5 },
  { code: 'r564', name: 'Region 564', tz: -6 },
  { code: 'r565', name: 'Region 565', tz: -5 },
  { code: 'r566', name: 'Region 566', tz: -4 },
  { code: 'r567', name: 'Region 567', tz: -3 },
  { code: 'r568', name: 'Region 568', tz: -2 },
  { code: 'r569', name: 'Region 569', tz: -1 },
  { code: 'r570', name: 'Region 570', tz: 0 },
  { code: 'r571', name: 'Region 571', tz: 1 },
  { code: 'r572', name: 'Region 572', tz: 2 },
  { code: 'r573', name: 'Region 573', tz: 3 },
  { code: 'r574', name: 'Region 574', tz: 4 },
  { code: 'r575', name: 'Region 575', tz: 5 },
  { code: 'r576', name: 'Region 576', tz: -6 },
  { code: 'r577', name: 'Region 577', tz: -5 },
  { code: 'r578', name: 'Region 578', tz: -4 },
  { code: 'r579', name: 'Region 579', tz: -3 },
  { code: 'r580', name: 'Region 580', tz: -2 },
  { code: 'r581', name: 'Region 581', tz: -1 },
  { code: 'r582', name: 'Region 582', tz: 0 },
  { code: 'r583', name: 'Region 583', tz: 1 },
  { code: 'r584', name: 'Region 584', tz: 2 },
  { code: 'r585', name: 'Region 585', tz: 3 },
  { code: 'r586', name: 'Region 586', tz: 4 },
  { code: 'r587', name: 'Region 587', tz: 5 },
  { code: 'r588', name: 'Region 588', tz: -6 },
  { code: 'r589', name: 'Region 589', tz: -5 },
  { code: 'r590', name: 'Region 590', tz: -4 },
  { code: 'r591', name: 'Region 591', tz: -3 },
  { code: 'r592', name: 'Region 592', tz: -2 },
  { code: 'r593', name: 'Region 593', tz: -1 },
  { code: 'r594', name: 'Region 594', tz: 0 },
  { code: 'r595', name: 'Region 595', tz: 1 },
  { code: 'r596', name: 'Region 596', tz: 2 },
  { code: 'r597', name: 'Region 597', tz: 3 },
  { code: 'r598', name: 'Region 598', tz: 4 },
  { code: 'r599', name: 'Region 599', tz: 5 },
  { code: 'r600', name: 'Region 600', tz: -6 },
  { code: 'r601', name: 'Region 601', tz: -5 },
  { code: 'r602', name: 'Region 602', tz: -4 },
  { code: 'r603', name: 'Region 603', tz: -3 },
  { code: 'r604', name: 'Region 604', tz: -2 },
  { code: 'r605', name: 'Region 605', tz: -1 },
  { code: 'r606', name: 'Region 606', tz: 0 },
  { code: 'r607', name: 'Region 607', tz: 1 },
  { code: 'r608', name: 'Region 608', tz: 2 },
  { code: 'r609', name: 'Region 609', tz: 3 },
  { code: 'r610', name: 'Region 610', tz: 4 },
  { code: 'r611', name: 'Region 611', tz: 5 },
  { code: 'r612', name: 'Region 612', tz: -6 },
  { code: 'r613', name: 'Region 613', tz: -5 },
  { code: 'r614', name: 'Region 614', tz: -4 },
  { code: 'r615', name: 'Region 615', tz: -3 },
  { code: 'r616', name: 'Region 616', tz: -2 },
  { code: 'r617', name: 'Region 617', tz: -1 },
  { code: 'r618', name: 'Region 618', tz: 0 },
  { code: 'r619', name: 'Region 619', tz: 1 },
  { code: 'r620', name: 'Region 620', tz: 2 },
  { code: 'r621', name: 'Region 621', tz: 3 },
  { code: 'r622', name: 'Region 622', tz: 4 },
  { code: 'r623', name: 'Region 623', tz: 5 },
  { code: 'r624', name: 'Region 624', tz: -6 },
  { code: 'r625', name: 'Region 625', tz: -5 },
  { code: 'r626', name: 'Region 626', tz: -4 },
  { code: 'r627', name: 'Region 627', tz: -3 },
  { code: 'r628', name: 'Region 628', tz: -2 },
  { code: 'r629', name: 'Region 629', tz: -1 },
  { code: 'r630', name: 'Region 630', tz: 0 },
  { code: 'r631', name: 'Region 631', tz: 1 },
  { code: 'r632', name: 'Region 632', tz: 2 },
  { code: 'r633', name: 'Region 633', tz: 3 },
  { code: 'r634', name: 'Region 634', tz: 4 },
  { code: 'r635', name: 'Region 635', tz: 5 },
  { code: 'r636', name: 'Region 636', tz: -6 },
  { code: 'r637', name: 'Region 637', tz: -5 },
  { code: 'r638', name: 'Region 638', tz: -4 },
  { code: 'r639', name: 'Region 639', tz: -3 },
  { code: 'r640', name: 'Region 640', tz: -2 },
  { code: 'r641', name: 'Region 641', tz: -1 },
  { code: 'r642', name: 'Region 642', tz: 0 },
  { code: 'r643', name: 'Region 643', tz: 1 },
  { code: 'r644', name: 'Region 644', tz: 2 },
  { code: 'r645', name: 'Region 645', tz: 3 },
  { code: 'r646', name: 'Region 646', tz: 4 },
  { code: 'r647', name: 'Region 647', tz: 5 },
  { code: 'r648', name: 'Region 648', tz: -6 },
  { code: 'r649', name: 'Region 649', tz: -5 },
  { code: 'r650', name: 'Region 650', tz: -4 },
  { code: 'r651', name: 'Region 651', tz: -3 },
  { code: 'r652', name: 'Region 652', tz: -2 },
  { code: 'r653', name: 'Region 653', tz: -1 },
  { code: 'r654', name: 'Region 654', tz: 0 },
  { code: 'r655', name: 'Region 655', tz: 1 },
  { code: 'r656', name: 'Region 656', tz: 2 },
  { code: 'r657', name: 'Region 657', tz: 3 },
  { code: 'r658', name: 'Region 658', tz: 4 },
  { code: 'r659', name: 'Region 659', tz: 5 },
  { code: 'r660', name: 'Region 660', tz: -6 },
  { code: 'r661', name: 'Region 661', tz: -5 },
  { code: 'r662', name: 'Region 662', tz: -4 },
  { code: 'r663', name: 'Region 663', tz: -3 },
  { code: 'r664', name: 'Region 664', tz: -2 },
  { code: 'r665', name: 'Region 665', tz: -1 },
  { code: 'r666', name: 'Region 666', tz: 0 },
  { code: 'r667', name: 'Region 667', tz: 1 },
  { code: 'r668', name: 'Region 668', tz: 2 },
  { code: 'r669', name: 'Region 669', tz: 3 },
  { code: 'r670', name: 'Region 670', tz: 4 },
  { code: 'r671', name: 'Region 671', tz: 5 },
  { code: 'r672', name: 'Region 672', tz: -6 },
  { code: 'r673', name: 'Region 673', tz: -5 },
  { code: 'r674', name: 'Region 674', tz: -4 },
  { code: 'r675', name: 'Region 675', tz: -3 },
  { code: 'r676', name: 'Region 676', tz: -2 },
  { code: 'r677', name: 'Region 677', tz: -1 },
  { code: 'r678', name: 'Region 678', tz: 0 },
  { code: 'r679', name: 'Region 679', tz: 1 },
  { code: 'r680', name: 'Region 680', tz: 2 },
  { code: 'r681', name: 'Region 681', tz: 3 },
  { code: 'r682', name: 'Region 682', tz: 4 },
  { code: 'r683', name: 'Region 683', tz: 5 },
  { code: 'r684', name: 'Region 684', tz: -6 },
  { code: 'r685', name: 'Region 685', tz: -5 },
  { code: 'r686', name: 'Region 686', tz: -4 },
  { code: 'r687', name: 'Region 687', tz: -3 },
  { code: 'r688', name: 'Region 688', tz: -2 },
  { code: 'r689', name: 'Region 689', tz: -1 },
  { code: 'r690', name: 'Region 690', tz: 0 },
  { code: 'r691', name: 'Region 691', tz: 1 },
  { code: 'r692', name: 'Region 692', tz: 2 },
  { code: 'r693', name: 'Region 693', tz: 3 },
  { code: 'r694', name: 'Region 694', tz: 4 },
  { code: 'r695', name: 'Region 695', tz: 5 },
  { code: 'r696', name: 'Region 696', tz: -6 },
  { code: 'r697', name: 'Region 697', tz: -5 },
  { code: 'r698', name: 'Region 698', tz: -4 },
  { code: 'r699', name: 'Region 699', tz: -3 },
  { code: 'r700', name: 'Region 700', tz: -2 },
  { code: 'r701', name: 'Region 701', tz: -1 },
  { code: 'r702', name: 'Region 702', tz: 0 },
  { code: 'r703', name: 'Region 703', tz: 1 },
  { code: 'r704', name: 'Region 704', tz: 2 },
  { code: 'r705', name: 'Region 705', tz: 3 },
  { code: 'r706', name: 'Region 706', tz: 4 },
  { code: 'r707', name: 'Region 707', tz: 5 },
  { code: 'r708', name: 'Region 708', tz: -6 },
  { code: 'r709', name: 'Region 709', tz: -5 },
  { code: 'r710', name: 'Region 710', tz: -4 },
  { code: 'r711', name: 'Region 711', tz: -3 },
  { code: 'r712', name: 'Region 712', tz: -2 },
  { code: 'r713', name: 'Region 713', tz: -1 },
  { code: 'r714', name: 'Region 714', tz: 0 },
  { code: 'r715', name: 'Region 715', tz: 1 },
  { code: 'r716', name: 'Region 716', tz: 2 },
  { code: 'r717', name: 'Region 717', tz: 3 },
  { code: 'r718', name: 'Region 718', tz: 4 },
  { code: 'r719', name: 'Region 719', tz: 5 },
  { code: 'r720', name: 'Region 720', tz: -6 },
  { code: 'r721', name: 'Region 721', tz: -5 },
  { code: 'r722', name: 'Region 722', tz: -4 },
  { code: 'r723', name: 'Region 723', tz: -3 },
  { code: 'r724', name: 'Region 724', tz: -2 },
  { code: 'r725', name: 'Region 725', tz: -1 },
  { code: 'r726', name: 'Region 726', tz: 0 },
  { code: 'r727', name: 'Region 727', tz: 1 },
  { code: 'r728', name: 'Region 728', tz: 2 },
  { code: 'r729', name: 'Region 729', tz: 3 },
  { code: 'r730', name: 'Region 730', tz: 4 },
  { code: 'r731', name: 'Region 731', tz: 5 },
  { code: 'r732', name: 'Region 732', tz: -6 },
  { code: 'r733', name: 'Region 733', tz: -5 },
  { code: 'r734', name: 'Region 734', tz: -4 },
  { code: 'r735', name: 'Region 735', tz: -3 },
  { code: 'r736', name: 'Region 736', tz: -2 },
  { code: 'r737', name: 'Region 737', tz: -1 },
  { code: 'r738', name: 'Region 738', tz: 0 },
  { code: 'r739', name: 'Region 739', tz: 1 },
  { code: 'r740', name: 'Region 740', tz: 2 },
  { code: 'r741', name: 'Region 741', tz: 3 },
  { code: 'r742', name: 'Region 742', tz: 4 },
  { code: 'r743', name: 'Region 743', tz: 5 },
  { code: 'r744', name: 'Region 744', tz: -6 },
  { code: 'r745', name: 'Region 745', tz: -5 },
  { code: 'r746', name: 'Region 746', tz: -4 },
  { code: 'r747', name: 'Region 747', tz: -3 },
  { code: 'r748', name: 'Region 748', tz: -2 },
  { code: 'r749', name: 'Region 749', tz: -1 },
  { code: 'r750', name: 'Region 750', tz: 0 },
  { code: 'r751', name: 'Region 751', tz: 1 },
  { code: 'r752', name: 'Region 752', tz: 2 },
  { code: 'r753', name: 'Region 753', tz: 3 },
  { code: 'r754', name: 'Region 754', tz: 4 },
  { code: 'r755', name: 'Region 755', tz: 5 },
  { code: 'r756', name: 'Region 756', tz: -6 },
  { code: 'r757', name: 'Region 757', tz: -5 },
  { code: 'r758', name: 'Region 758', tz: -4 },
  { code: 'r759', name: 'Region 759', tz: -3 },
  { code: 'r760', name: 'Region 760', tz: -2 },
  { code: 'r761', name: 'Region 761', tz: -1 },
  { code: 'r762', name: 'Region 762', tz: 0 },
  { code: 'r763', name: 'Region 763', tz: 1 },
  { code: 'r764', name: 'Region 764', tz: 2 },
  { code: 'r765', name: 'Region 765', tz: 3 },
  { code: 'r766', name: 'Region 766', tz: 4 },
  { code: 'r767', name: 'Region 767', tz: 5 },
  { code: 'r768', name: 'Region 768', tz: -6 },
  { code: 'r769', name: 'Region 769', tz: -5 },
  { code: 'r770', name: 'Region 770', tz: -4 },
  { code: 'r771', name: 'Region 771', tz: -3 },
  { code: 'r772', name: 'Region 772', tz: -2 },
  { code: 'r773', name: 'Region 773', tz: -1 },
  { code: 'r774', name: 'Region 774', tz: 0 },
  { code: 'r775', name: 'Region 775', tz: 1 },
  { code: 'r776', name: 'Region 776', tz: 2 },
  { code: 'r777', name: 'Region 777', tz: 3 },
  { code: 'r778', name: 'Region 778', tz: 4 },
  { code: 'r779', name: 'Region 779', tz: 5 },
  { code: 'r780', name: 'Region 780', tz: -6 },
  { code: 'r781', name: 'Region 781', tz: -5 },
  { code: 'r782', name: 'Region 782', tz: -4 },
  { code: 'r783', name: 'Region 783', tz: -3 },
  { code: 'r784', name: 'Region 784', tz: -2 },
  { code: 'r785', name: 'Region 785', tz: -1 },
  { code: 'r786', name: 'Region 786', tz: 0 },
  { code: 'r787', name: 'Region 787', tz: 1 },
  { code: 'r788', name: 'Region 788', tz: 2 },
  { code: 'r789', name: 'Region 789', tz: 3 },
  { code: 'r790', name: 'Region 790', tz: 4 },
  { code: 'r791', name: 'Region 791', tz: 5 },
  { code: 'r792', name: 'Region 792', tz: -6 },
  { code: 'r793', name: 'Region 793', tz: -5 },
  { code: 'r794', name: 'Region 794', tz: -4 },
  { code: 'r795', name: 'Region 795', tz: -3 },
  { code: 'r796', name: 'Region 796', tz: -2 },
  { code: 'r797', name: 'Region 797', tz: -1 },
  { code: 'r798', name: 'Region 798', tz: 0 },
  { code: 'r799', name: 'Region 799', tz: 1 },
  { code: 'r800', name: 'Region 800', tz: 2 },
];

function regionByCode(code) { return REGIONS.find((r) => r.code === code) || null; }
function regionName(code) { const r = regionByCode(code); return r ? r.name : 'Unknown'; }
function regionTimezone(code) { const r = regionByCode(code); return r ? r.tz : 0; }
function regionLabel(code) { return code.toUpperCase() + ' · ' + regionName(code); }

// ==== store ====
function createStore(items) {
  const list = Array.isArray(items) ? items.slice() : [];
  const nextId = list.reduce((m, i) => Math.max(m, Number(i.id) || 0), 0) + 1;
  return { items: list, nextId };
}
function addItem(store, item) {
  const rec = { customer: '', region: 'r001', category: 'general', amountCents: 0, date: '2026-01-01', status: 'open', ...(item || {}) };
  rec.id = store.nextId++;
  store.items.push(rec);
  return rec;
}
function getItem(store, id) { return store.items.find((i) => i.id === id) || null; }
function removeItem(store, id) { const i = store.items.findIndex((x) => x.id === id); if (i < 0) return false; store.items.splice(i, 1); return true; }
function listItems(store) { return store.items.slice(); }
function totals(store) { const out = {}; for (const i of store.items) out[i.customer] = (out[i.customer] || 0) + i.amountCents; return out; }
function filterItems(store, pred) { return store.items.filter(pred); }
function updateItem(store, id, patch) { const it = getItem(store, id); if (!it) return null; Object.assign(it, patch || {}, { id }); return it; }
function sortItems(store, key) { return store.items.slice().sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0)); }
function indexByRegion(store) { const out = {}; for (const i of store.items) (out[i.region] = out[i.region] || []).push(i); return out; }

// ==== format ====
const SYMBOLS = { USD: '$', EUR: '€', GBP: '£' };
function formatMoney(cents, currency) { const s = SYMBOLS[currency] || ''; return s + (Number(cents) / 100).toFixed(2); }
function formatPercent(n, digits) { return (Number(n) * 100).toFixed(digits == null ? 1 : digits) + '%'; }
function slugify(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
function titleCase(s) { return String(s).replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase()); }
function padLeft(s, n, ch) { return String(s).padStart(n, ch || ' '); }
function truncate(s, n) { const t = String(s); return t.length <= n ? t : t.slice(0, Math.max(0, n - 1)) + '…'; }
function bulletList(xs) { return xs.map((x) => '- ' + x).join('\n'); }
function formatDate(d) { return String(d).slice(0, 10); }
function humanBytes(n) { const u = ['B', 'KB', 'MB', 'GB']; let v = Number(n); let i = 0; while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; } return round2(v) + ' ' + u[i]; }

// ==== csv ====
function csvEscape(v) { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function csvLine(values) { return values.map(csvEscape).join(','); }
function parseCsvLine(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
function exportCsv(items, columns) {
  const cols = columns || ['id', 'customer', 'region', 'category', 'amountCents', 'date', 'status'];
  return [cols.join(',')].concat(items.map((i) => csvLine(cols.map((c) => i[c])))).join('\n') + '\n';
}
function importCsv(text) {
  const lines = String(text).trim().split(/\r?\n/);
  const header = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => { const vals = parseCsvLine(line); const o = {}; header.forEach((h, i) => { o[h] = vals[i]; }); o.amountCents = Number(o.amountCents) || 0; return o; });
}

// ==== report ====
function buildSummary(store) { const byStatus = {}; for (const i of store.items) byStatus[i.status] = (byStatus[i.status] || 0) + 1; return { count: store.items.length, totalCents: sum(store.items.map((i) => i.amountCents)), byStatus }; }
function topRegions(store, n) { const t = {}; for (const i of store.items) t[i.region] = (t[i.region] || 0) + i.amountCents; return Object.entries(t).sort((a, b) => b[1] - a[1]).slice(0, n || 3); }
function monthlyTotals(store) { const out = {}; for (const i of store.items) { const m = formatDate(i.date).slice(0, 7); out[m] = (out[m] || 0) + i.amountCents; } return out; }
function byCategory(store) { const out = {}; for (const i of store.items) { const c = i.category || 'general'; out[c] = (out[c] || 0) + i.amountCents; } return out; }
function renderReport(store) { const s = buildSummary(store); const lines = ['Items: ' + s.count, 'Total: ' + formatMoney(s.totalCents, 'USD')]; for (const [k, v] of Object.entries(s.byStatus)) lines.push(k + ': ' + v); return lines.join('\n'); }

// ==== api ====
module.exports = { mergeDefaults, parseConfig, validateConfig, configKey, mean, median, mode, variance, stddev, percentile, sum, minMax, clamp, round2, histogram, regionByCode, regionName, regionTimezone, regionLabel, createStore, addItem, getItem, removeItem, listItems, totals, filterItems, updateItem, sortItems, indexByRegion, formatMoney, formatPercent, slugify, titleCase, padLeft, truncate, bulletList, formatDate, humanBytes, csvEscape, csvLine, parseCsvLine, exportCsv, importCsv, buildSummary, topRegions, monthlyTotals, byCategory, renderReport, compat01, compat02, compat03, compat04, compat05, compat06, compat07, compat08, compat09, compat10, compat11, compat12, compat13, compat14, compat15, compat16, compat17, compat18, compat19, compat20, compat21, compat22, compat23, compat24, compat25, compat26, compat27, compat28, compat29, compat30, compat31, compat32, compat33, compat34, compat35, compat36, compat37, compat38, compat39, compat40, compat41, compat42, compat43, compat44, compat45, compat46, compat47, compat48, compat49, compat50, compat51, compat52, compat53, compat54, compat55, compat56, compat57, compat58, compat59, compat60, compat61, compat62, compat63, compat64, compat65, compat66, compat67, compat68, compat69, compat70, compat71, compat72, compat73, compat74, compat75, compat76, compat77, compat78, compat79, compat80 };
