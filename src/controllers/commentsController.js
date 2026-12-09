import { listForDay, addComment, getOwnComment, updateComment, deleteComment } from '../models/dayCommentModel.js';
import { getTimezone } from '../models/userModel.js';
import { notFound } from '../middleware/errorHandler.js';
import { COPY, readComment } from '../middleware/validation/comments.js';
import { formatter, safeZone, localDate, isRealDate, addDays } from '../lib/time.js';

// R38–R42 (T-022): comments on one day of a patient's data. Sensitive health data (I8): read and written
// only through req.patient.id, after requirePatientAccess (the patient or an accepted caregiver).
// Authors edit their own; the patient may also delete anyone's on their days. Flashes are fixed copy (I10).

const EARLIEST = '2000-01-01';

const dayHref = (req, date) => `/patients/${req.patient.id}/days/${date}`;
const today = async (req) => localDate(new Date(), safeZone(await getTimezone(req.patient.id)));

// :date is a real 'YYYY-MM-DD' from 2000-01-01 to today in the patient's zone; anything else is the 404.
export async function requireDay(req, res, next) {
  try {
    const raw = req.params.date;
    if (isRealDate(raw) && raw >= EARLIEST) {
      const last = await today(req);
      if (raw <= last) {
        req.day = { date: raw, today: last };
        return next();
      }
    }
    return notFound(req, res, next);
  } catch (err) {
    return next(err);
  }
}

// :commentId is a bigint and stays a string. Anything else is the normal 404, with no query.
export function requireCommentId(req, res, next) {
  const raw = req.params.commentId;
  if (typeof raw === 'string' && /^[1-9]\d{0,17}$/.test(raw)) return next();
  return notFound(req, res, next);
}

// "Thursday, January 15, 2026": the date is a calendar day, so it is formatted in UTC, not a zone.
const longDate = (date) =>
  formatter('UTC', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(`${date}T00:00:00Z`));

async function renderDay(req, res, status, { body = '', error = null } = {}) {
  const { date, today: last } = req.day;
  const me = req.user.id;
  const rows = await listForDay(req.patient.id, date);
  const base = `/patients/${req.patient.id}/comments`;
  return res.status(status).render('pages/day', {
    title: error ? `Error: Comments for ${longDate(date)}` : `Comments for ${longDate(date)}`,
    heading: longDate(date),
    isOwner: req.patient.isOwner,
    patientName: req.patient.name,
    action: `${dayHref(req, date)}/comments`,
    dashboardHref: `/patients/${req.patient.id}/dashboard`,
    prevHref: date > EARLIEST ? dayHref(req, addDays(date, -1)) : null,
    nextHref: date < last ? dayHref(req, addDays(date, 1)) : null,
    comments: rows.map((c) => ({
      author: c.author_id === null ? 'Deleted account' : c.author_id === me ? 'You' : c.author_name,
      body: c.body,
      edited: c.edited,
      editHref: c.author_id === me ? `${base}/${c.id}/edit` : null,
      deleteAction: c.author_id === me || req.patient.isOwner ? `${base}/${c.id}/delete` : null,
    })),
    body,
    error,
  });
}

export async function showDay(req, res, next) {
  try {
    return await renderDay(req, res, 200);
  } catch (err) {
    return next(err);
  }
}

// The same author, day and text twice stores one row and replies the same way (a double click).
export async function createComment(req, res, next) {
  try {
    const { ok, body } = readComment(req);
    if (!ok) return await renderDay(req, res, 422, { body, error: COPY.body });
    await addComment(req.patient.id, req.user.id, req.day.date, body);
    req.flash('success', 'Comment added.');
    return res.redirect(303, dayHref(req, req.day.date));
  } catch (err) {
    return next(err);
  }
}

function renderForm(req, res, status, { id, date, body, error = null }) {
  return res.status(status).render('pages/comment-form', {
    title: error ? 'Error: Edit comment' : 'Edit comment',
    action: `/patients/${req.patient.id}/comments/${id}`,
    cancelHref: dayHref(req, date),
    body,
    error,
  });
}

export async function editComment(req, res, next) {
  try {
    const c = await getOwnComment(req.patient.id, req.user.id, req.params.commentId);
    if (!c) return notFound(req, res, next);
    return renderForm(req, res, 200, { id: c.id, date: c.date, body: c.body });
  } catch (err) {
    return next(err);
  }
}

export async function saveComment(req, res, next) {
  try {
    const id = req.params.commentId;
    const own = await getOwnComment(req.patient.id, req.user.id, id);
    if (!own) return notFound(req, res, next);
    const { ok, body } = readComment(req);
    if (!ok) return renderForm(req, res, 422, { id, date: own.date, body, error: COPY.body });
    // Saving the same text changes nothing, so the comment is not marked "(edited)".
    if (body === own.body) return res.redirect(303, dayHref(req, own.date));
    let date;
    try {
      date = await updateComment(req.patient.id, req.user.id, id, body);
    } catch (err) {
      if (err.code === '23505' && err.constraint === 'day_comments_once') {
        return renderForm(req, res, 422, { id, date: own.date, body, error: COPY.duplicate });
      }
      throw err;
    }
    if (!date) return notFound(req, res, next);
    req.flash('success', 'Comment updated.');
    return res.redirect(303, dayHref(req, date));
  } catch (err) {
    return next(err);
  }
}

// Idempotent: a repeat (double tap, already gone, not yours) changes nothing and gives no message.
export async function removeComment(req, res, next) {
  try {
    const date = await deleteComment(req.patient.id, req.user.id, req.params.commentId);
    if (date) req.flash('success', 'Comment deleted.');
    return res.redirect(303, dayHref(req, date ?? (await today(req))));
  } catch (err) {
    return next(err);
  }
}
