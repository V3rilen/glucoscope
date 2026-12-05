// T-018 AC7: the xDrip+ entry rules, plus a known-answer check on the stored hash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEntries, NotEntriesError } from '../src/lib/xdripEntries.js';
import { hashForStorage } from '../src/models/uploadSecretModel.js';

const NOW = Date.UTC(2026, 11, 5, 12);
const HOUR = 3600000;
const MIN = Date.UTC(2000, 0, 1);
const e = (o = {}) => ({ type: 'sgv', sgv: 120, date: NOW - 60000, ...o });

test('a body that is not an array or object is refused; a single object is wrapped', () => {
  for (const body of [null, 'x', 5, true]) assert.throws(() => parseEntries(body, NOW), NotEntriesError);
  assert.deepEqual(parseEntries(e(), NOW), {
    readings: [{ date: NOW - 60000, sgv: 120, direction: null, device: null, noise: null }], skipped: 0, repeats: 0,
  });
});

test('required fields: an entry failing any of them is skipped', () => {
  const bad = [null, 7, [], e({ type: 'mbg' }), e({ type: undefined }), e({ sgv: 19 }), e({ sgv: 601 }), e({ sgv: 120.5 }),
    e({ sgv: '120' }), e({ date: MIN - 1 }), e({ date: NOW + HOUR + 1 }), e({ date: '1764936000000' }), e({ date: 1.5 })];
  const r = parseEntries([...bad, e({ sgv: 20, date: MIN }), e({ sgv: 600, date: NOW + HOUR })], NOW);
  assert.equal(r.skipped, bad.length);
  assert.deepEqual(r.readings.map((x) => [x.sgv, x.date]), [[20, MIN], [600, NOW + HOUR]]);
});

test('optional fields: a bad value becomes null and the entry is kept', () => {
  const ok = parseEntries(e({ direction: 'Flat', device: 'xDrip-DexcomG6', noise: 1 }), NOW).readings[0];
  assert.deepEqual([ok.direction, ok.device, ok.noise], ['Flat', 'xDrip-DexcomG6', 1]);
  const bad = [
    e({ direction: '', device: '', noise: -1 }),
    e({ direction: 'd'.repeat(33), device: 'v'.repeat(101), noise: 10, date: NOW - 1 }),
    e({ direction: 'Fl\u0000at', device: 'x\u0000', noise: 1.5, date: NOW - 2 }),
    e({ direction: 5, device: {}, noise: '1', date: NOW - 3 }),
  ];
  for (const r of parseEntries(bad, NOW).readings) assert.deepEqual([r.direction, r.device, r.noise], [null, null, null]);
  const edge = parseEntries(e({ direction: 'd'.repeat(32), device: 'v'.repeat(100), noise: 9 }), NOW).readings[0];
  assert.deepEqual([edge.direction.length, edge.device.length, edge.noise], [32, 100, 9]);
});

test('readings are sorted by date and a repeated date keeps the last copy', () => {
  const r = parseEntries([e({ date: NOW - 2, sgv: 100 }), e({ date: NOW - 3 }), e({ date: NOW - 2, sgv: 101 })], NOW);
  assert.deepEqual(r.readings.map((x) => [x.date, x.sgv]), [[NOW - 3, 120], [NOW - 2, 101]]);
  assert.equal(r.repeats, 1);
  assert.deepEqual(parseEntries([], NOW), { readings: [], skipped: 0, repeats: 0 });
});

test('hashForStorage is SHA-256 of the lowercase hex SHA-1 (known answer)', () => {
  // sha1("abc"), and the SHA-256 of that 40-char string computed outside Node.
  const sha1 = 'a9993e364706816aba3e25717850c26c9cd0d89d';
  const expected = '999b5233407e71fb28c80c218006341179cd67a83b64a56c0ac25064e094c441';
  assert.equal(hashForStorage(sha1), expected);
  assert.equal(hashForStorage(sha1.toUpperCase()), expected);
});
