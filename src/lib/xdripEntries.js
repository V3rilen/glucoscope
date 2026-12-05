// Turns an xDrip+ /api/v1/entries body into rows for glucose_readings.
// Every kept value satisfies the CHECKs in 0001, so the phone can never make the batch fail.
const MIN_DATE = Date.UTC(2000, 0, 1);
const HOUR = 60 * 60 * 1000;

export class NotEntriesError extends Error {}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const text = (v, max) => (typeof v === 'string' && v.length >= 1 && v.length <= max && !v.includes('\u0000') ? v : null);

// Returns { readings, skipped, repeats }. Throws NotEntriesError for a body that is
// neither an array nor an object.
export function parseEntries(body, now = Date.now()) {
  let list;
  if (Array.isArray(body)) list = body;
  else if (isObject(body)) list = [body];
  else throw new NotEntriesError();

  let skipped = 0;
  const byDate = new Map();
  for (const e of list) {
    if (!isObject(e) || e.type !== 'sgv' || !intIn(e.sgv, 20, 600) || !intIn(e.date, MIN_DATE, now + HOUR)) {
      skipped += 1;
      continue;
    }
    // A repeated date keeps the last copy.
    byDate.set(e.date, {
      date: e.date,
      sgv: e.sgv,
      direction: text(e.direction, 32),
      device: text(e.device, 100),
      noise: intIn(e.noise, 0, 9) ? e.noise : null,
    });
  }
  const readings = [...byDate.values()].sort((a, b) => a.date - b.date);
  return { readings, skipped, repeats: list.length - skipped - readings.length };
}
