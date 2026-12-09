import {
  listManualReadings,
  getManualReading,
  insertManualReading,
  updateManualReading,
  deleteManualReading,
} from '../models/readingModel.js';
import { getTimezone } from '../models/userModel.js';
import { notFound } from '../middleware/errorHandler.js';
import { COPY, readReading } from '../middleware/validation/readings.js';
import { safeZone, formatter, zonedToUtc, toLocalInput } from '../lib/time.js';

// Fingerstick (manual) readings, R18–R23. Health data is read and written only through req.patient.id (I8).
// R18 is readable by an accepted caregiver (T-022): no add, edit or delete links then. R19–R23 are owner-only
// (requireOwner in src/routes/readings.js).

const PAGE_SIZE = 25;
const EARLIEST = Date.UTC(2000, 0, 1);
const DRIFT_MS = 60000;

const base = (req) => `/patients/${req.patient.id}/readings`;
const zoneOf = async (req) => safeZone(await getTimezone(req.patient.id));

// :readingId is a bigint and stays a string. Anything else is the normal 404, with no query.
export function requireReadingId(req, res, next) {
  const raw = req.params.readingId;
  if (typeof raw === 'string' && /^[1-9]\d{0,17}$/.test(raw)) return next();
  return notFound(req, res, next);
}

// "Jan 15, 8:30 AM", with the year when it is not this year in the zone.
function formatWhen(date, zone, now) {
  const year = (d) => formatter(zone, { year: 'numeric' }).format(d);
  const withYear = year(date) !== year(now);
  return formatter(zone, {
    ...(withYear ? { year: 'numeric' } : {}),
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function renderForm(req, res, status, { mode, values, errors = {}, zone, readingId }) {
  const add = mode === 'add';
  const heading = add ? 'Add a fingerstick' : 'Edit fingerstick';
  res.status(status).render('pages/reading-form', {
    title: Object.keys(errors).length ? `Error: ${heading}` : heading,
    heading,
    action: add ? base(req) : `${base(req)}/${readingId}`,
    submitLabel: add ? 'Save fingerstick' : 'Save changes',
    cancelHref: base(req),
    values,
    errors,
    zone,
  });
}

// Shape errors from the validator, then the time read in the patient's zone and bounded to [2000, now + 1 min].
async function readForm(req) {
  const { ok, errors, values } = readReading(req);
  const zone = await zoneOf(req);
  let time = null;
  if (!errors.readingTime) {
    time = zonedToUtc(values.readingTime.trim(), zone);
    if (!time || time.getTime() < EARLIEST || time.getTime() > Date.now() + DRIFT_MS) errors.readingTime = COPY.readingTime;
  }
  const valid = ok && !errors.readingTime;
  const reading = valid ? { time, mgdl: Number(req.body.mgdl), notes: req.body.notes || null } : null;
  return { reading, errors, values, zone };
}

export async function listReadings(req, res, next) {
  try {
    const raw = req.query.page;
    const page = typeof raw === 'string' && /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : 1;
    const zone = await zoneOf(req);
    const rows = await listManualReadings(req.patient.id, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE);
    const now = new Date();
    const href = base(req);
    return res.render('pages/readings', {
      title: 'Fingerstick readings',
      isOwner: req.patient.isOwner,
      patientName: req.patient.name,
      zone,
      page,
      addHref: `${href}/new`,
      dashboardHref: `/patients/${req.patient.id}/dashboard`,
      firstHref: href,
      prevHref: page > 1 ? `${href}?page=${page - 1}` : null,
      nextHref: rows.length > PAGE_SIZE ? `${href}?page=${page + 1}` : null,
      readings: rows.slice(0, PAGE_SIZE).map((r) => ({
        when: formatWhen(r.reading_time, zone, now),
        mgdl: r.mgdl,
        notes: r.notes,
        editHref: `${href}/${r.id}/edit`,
        deleteAction: `${href}/${r.id}/delete`,
      })),
    });
  } catch (err) {
    return next(err);
  }
}

export async function newReading(req, res, next) {
  try {
    const zone = await zoneOf(req);
    return renderForm(req, res, 200, { mode: 'add', zone, values: { mgdl: '', readingTime: toLocalInput(new Date(), zone), notes: '' } });
  } catch (err) {
    return next(err);
  }
}

// A repeat of the same time and value stores nothing and replies the same way, so a double-clicked Save shows one row.
export async function createReading(req, res, next) {
  try {
    const { reading, errors, values, zone } = await readForm(req);
    if (!reading) return renderForm(req, res, 422, { mode: 'add', values, errors, zone });
    await insertManualReading(req.patient.id, reading);
    req.flash('success', 'Fingerstick saved.');
    return res.redirect(303, base(req));
  } catch (err) {
    return next(err);
  }
}

export async function editReading(req, res, next) {
  try {
    const row = await getManualReading(req.patient.id, req.params.readingId);
    if (!row) return notFound(req, res, next);
    const zone = await zoneOf(req);
    const values = { mgdl: String(row.mgdl), readingTime: toLocalInput(row.reading_time, zone), notes: row.notes ?? '' };
    return renderForm(req, res, 200, { mode: 'edit', values, zone, readingId: req.params.readingId });
  } catch (err) {
    return next(err);
  }
}

export async function updateReading(req, res, next) {
  try {
    const readingId = req.params.readingId;
    const { reading, errors, values, zone } = await readForm(req);
    if (!reading) return renderForm(req, res, 422, { mode: 'edit', values, errors, zone, readingId });
    let rows;
    try {
      rows = await updateManualReading(req.patient.id, readingId, reading);
    } catch (err) {
      if (err.code === '23505' && err.constraint === 'glucose_readings_manual_unique') {
        return renderForm(req, res, 422, { mode: 'edit', values, errors: { readingTime: COPY.duplicate }, zone, readingId });
      }
      throw err;
    }
    if (rows === 0) return notFound(req, res, next);
    req.flash('success', 'Fingerstick updated.');
    return res.redirect(303, base(req));
  } catch (err) {
    return next(err);
  }
}

// Idempotent: a repeat (double tap, already gone) changes nothing and gives no message.
export async function deleteReading(req, res, next) {
  try {
    if ((await deleteManualReading(req.patient.id, req.params.readingId)) === 1) req.flash('success', 'Fingerstick deleted.');
    return res.redirect(303, base(req));
  } catch (err) {
    return next(err);
  }
}
