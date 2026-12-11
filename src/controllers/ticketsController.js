import { STATUSES, fileTicket, listForUser, listAll, getTicket, addMessage, transition } from '../models/ticketModel.js';
import { getTimezone } from '../models/userModel.js';
import { notFound } from '../middleware/errorHandler.js';
import { readTicket } from '../middleware/validation/tickets.js';
import { formatter, safeZone } from '../lib/time.js';

// R58–R67 (T-028): support tickets. Users see only their own tickets (R58–R62); admins see every
// ticket under the /admin gate (R63–R67). Flashes are fixed copy (I10).

const MAX_INT = 2147483647;
const PAGE_SIZE = 25;
const MINE = '/support';
const ADMIN = '/admin/tickets';

export const STATUS_LABELS = Object.freeze({
  open: 'Open',
  in_progress: 'In progress',
  completed: 'Completed',
  wont_complete: "Won't complete",
});
export const CATEGORY_LABELS = Object.freeze({ bug: 'Bug report', feature: 'Feature request', help: 'Help' });
const HISTORY_TEXT = {
  open: 'Ticket opened',
  in_progress: 'Marked in progress',
  completed: 'Marked completed',
  wont_complete: "Marked won't complete",
};
const DONE = {
  start: 'Ticket marked in progress.',
  complete: 'Ticket marked completed.',
  'wont-complete': "Ticket marked won't complete.",
};
const SENT = 'Your ticket has been sent.';
const ALREADY_OPEN = "You already have an open ticket with this subject, so we didn't send a new one. Add any details as a reply.";
const REPLY_SENT = 'Reply sent.';
const CLOSED = "This ticket is closed, so it can't take new replies. If you still need help, send a new ticket.";
const FILTERS = Object.freeze([...STATUSES, 'all']);

const isActive = (status) => status === 'open' || status === 'in_progress';
const mineHref = (id) => `${MINE}/${id}`;
const adminHref = (id) => `${ADMIN}/${id}`;

// :ticketId must be a positive int4; anything else is the 404 with no query.
export function requireTicketId(req, res, next) {
  const raw = req.params.ticketId;
  if (typeof raw === 'string' && /^[1-9]\d{0,9}$/.test(raw) && Number(raw) <= MAX_INT) {
    req.ticketId = Number(raw);
    return next();
  }
  return notFound(req, res, next);
}

async function datesFor(req) {
  const zone = safeZone(await getTimezone(req.user.id));
  const day = formatter(zone, { year: 'numeric', month: 'short', day: 'numeric' });
  const time = formatter(zone, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return { zone, day: (d) => day.format(d), when: (d) => time.format(d) };
}

// R58
export async function showMyTickets(req, res, next) {
  try {
    const [rows, dates] = await Promise.all([listForUser(req.user.id), datesFor(req)]);
    return res.render('pages/tickets', {
      title: 'My tickets',
      tickets: rows.map((t) => ({
        subject: t.subject,
        href: mineHref(t.id),
        category: CATEGORY_LABELS[t.category],
        status: STATUS_LABELS[t.status],
        filed: dates.day(t.created_at),
      })),
    });
  } catch (err) {
    return next(err);
  }
}

function renderForm(res, status, { values = { category: '', subject: '', body: '' }, errors = {} } = {}) {
  return res.status(status).render('pages/ticket-form', {
    title: Object.keys(errors).length ? 'Error: New ticket' : 'New ticket',
    values,
    errors,
    categories: Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label })),
  });
}

// R59
export function newTicket(req, res) {
  return renderForm(res, 200);
}

// R60. A double submit stores nothing and goes to the ticket the first submit made.
export async function createTicket(req, res, next) {
  try {
    const { ok, errors, values } = readTicket(req);
    if (!ok) return renderForm(res, 422, { values, errors });
    const { id, created } = await fileTicket(req.user.id, values);
    if (!id) return res.redirect(303, MINE);
    req.flash(created ? 'success' : 'info', created ? SENT : ALREADY_OPEN);
    return res.redirect(303, mineHref(id));
  } catch (err) {
    return next(err);
  }
}

// The R61 / R64 page. `admin` adds the filer, the status controls and admin-side links.
async function renderTicket(req, res, ticket, { admin, status = 200, body = '', error = null }) {
  const dates = await datesFor(req);
  const active = isActive(ticket.status);
  const base = admin ? adminHref(ticket.id) : mineHref(ticket.id);
  const author = (m) => {
    if (m.author_id === null) return 'Deleted account';
    if (m.author_id === req.user.id) return 'You';
    return m.author_role === 'admin' ? `${m.author_name} (Admin)` : m.author_name;
  };
  const who = (h) => {
    if (h.changed_by === null) return 'Deleted account';
    return h.changed_by === req.user.id ? 'You' : h.changed_by_name;
  };
  const can = (action) => {
    if (!admin) return null;
    const allowed = { start: ticket.status === 'open', complete: ticket.status === 'in_progress', 'wont-complete': active };
    return allowed[action] ? `${base}/${action}` : null;
  };
  return res.status(status).render('pages/ticket', {
    title: error ? `Error: ${ticket.subject}` : ticket.subject,
    admin,
    ticket: {
      subject: ticket.subject,
      category: CATEGORY_LABELS[ticket.category],
      status: STATUS_LABELS[ticket.status],
      filed: dates.when(ticket.created_at),
      filerName: ticket.filer_name,
      filerEmail: ticket.filer_email,
      active,
    },
    messages: ticket.messages.map((m) => ({ author: author(m), body: m.body, when: dates.when(m.created_at) })),
    history: ticket.history.map((h) => ({ what: HISTORY_TEXT[h.to_status], who: who(h), when: dates.when(h.changed_at) })),
    zone: dates.zone,
    actions: { start: can('start'), complete: can('complete'), wontComplete: can('wont-complete') },
    replyAction: active ? `${base}/messages` : null,
    backHref: admin ? `${ADMIN}?status=${ticket.status}` : MINE,
    body,
    error,
  });
}

// R61, R64
export function showTicket({ admin }) {
  return async (req, res, next) => {
    try {
      const ticket = await getTicket(req.ticketId, admin ? null : req.user.id);
      if (!ticket) return notFound(req, res, next);
      return await renderTicket(req, res, ticket, { admin });
    } catch (err) {
      return next(err);
    }
  };
}

// R62, R67. Load first (not yours → 404; the 422 needs the page), then the guarded insert.
export function reply({ admin }) {
  return async (req, res, next) => {
    try {
      const filerId = admin ? null : req.user.id;
      const ticket = await getTicket(req.ticketId, filerId);
      if (!ticket) return notFound(req, res, next);
      const base = admin ? adminHref(ticket.id) : mineHref(ticket.id);
      const { ok, errors, values } = readTicket(req);
      if (!ok) return await renderTicket(req, res, ticket, { admin, status: 422, body: values.body, error: errors.body });
      const outcome = await addMessage(ticket.id, req.user.id, values.body, filerId);
      req.flash(outcome === 'sent' ? 'success' : 'info', outcome === 'sent' ? REPLY_SENT : CLOSED);
      return res.redirect(303, base);
    } catch (err) {
      return next(err);
    }
  };
}

// R63
export async function listTickets(req, res, next) {
  try {
    const rawStatus = req.query.status;
    const filter = typeof rawStatus === 'string' && FILTERS.includes(rawStatus) ? rawStatus : 'open';
    const rawPage = req.query.page;
    const page = typeof rawPage === 'string' && /^[1-9]\d{0,4}$/.test(rawPage) ? Number(rawPage) : 1;
    const [rows, dates] = await Promise.all([
      listAll({ status: filter === 'all' ? null : filter, limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE }),
      datesFor(req),
    ]);
    const pageHref = (p) => `${ADMIN}?${new URLSearchParams({ status: filter, page: String(p) })}`;
    return res.render('pages/admin-tickets', {
      title: 'Tickets',
      filter,
      filterLabel: filter === 'all' ? null : STATUS_LABELS[filter],
      filters: FILTERS.map((f) => ({
        label: f === 'all' ? 'All' : STATUS_LABELS[f],
        href: `${ADMIN}?status=${f}`,
        current: f === filter,
      })),
      page,
      tickets: rows.slice(0, PAGE_SIZE).map((t) => ({
        subject: t.subject,
        href: adminHref(t.id),
        filer: t.filer_name,
        category: CATEGORY_LABELS[t.category],
        status: STATUS_LABELS[t.status],
        filed: dates.day(t.created_at),
      })),
      firstHref: `${ADMIN}?status=${filter}`,
      prevHref: page > 1 ? pageHref(page - 1) : null,
      nextHref: rows.length > PAGE_SIZE ? pageHref(page + 1) : null,
    });
  } catch (err) {
    return next(err);
  }
}

// R65, R66. A stale, repeated or disallowed change is a quiet 303 back (no flash).
export function changeTicket(action) {
  return async (req, res, next) => {
    try {
      if (await transition(action, req.ticketId, req.user.id)) req.flash('success', DONE[action]);
      return res.redirect(303, adminHref(req.ticketId));
    } catch (err) {
      return next(err);
    }
  };
}
