import { invite, requestCare, transition, listForUser, getForUser } from '../models/careLinkModel.js';
import { getTimezone } from '../models/userModel.js';
import { notFound } from '../middleware/errorHandler.js';
import { COPY, readInvite } from '../middleware/validation/sharing.js';
import { formatter, safeZone } from '../lib/time.js';

// R31–R37 (T-022) and R55 (T-025): care-link invites and their history. Flashes are fixed copy (I10).

const MAX_INT = 2147483647;
const SHARING = '/sharing';

export const STATUS_LABELS = Object.freeze({
  pending: 'Waiting for reply',
  accepted: 'Sharing',
  declined: 'Declined',
  cancelled: 'Cancelled',
  revoked: 'Stopped',
});

const INVITE_SENT = "If that email belongs to a Glucoscope account, they'll see your invite on their Sharing page.";
const REQUEST_SENT = "If that email belongs to a Glucoscope account, they'll see your request on their Sharing page.";
const DONE = { accept: 'Invite accepted.', decline: 'Invite declined.', cancel: 'Invite cancelled.', revoke: 'Sharing stopped.' };

// :linkId must be a positive int4; anything else is the 404 with no query.
export function requireLinkId(req, res, next) {
  const raw = req.params.linkId;
  if (typeof raw === 'string' && /^[1-9]\d{0,9}$/.test(raw) && Number(raw) <= MAX_INT) {
    req.linkId = Number(raw);
    return next();
  }
  return notFound(req, res, next);
}

// T-025: who sent the invite. The recipient's name is shown to the sender only once the invite was
// accepted (accepted or revoked), so an invite never reveals the invitee's display name; the sender's
// name is always shown to the recipient.
const sentBy = (l, userId) => (l.invited_by === 'caregiver' ? l.caregiver_id : l.patient_id) === userId;
const nameShown = (l) => l.status === 'accepted' || l.status === 'revoked';

function viewLink(l, userId) {
  const mine = l.patient_id === userId; // I am the patient: the link shares my data
  const sentByMe = sentBy(l, userId);
  const [otherName, otherEmail] = mine ? [l.caregiver_name, l.caregiver_email] : [l.patient_name, l.patient_email];
  return {
    id: l.id,
    mine,
    sentByMe,
    status: l.status,
    statusLabel: STATUS_LABELS[l.status],
    name: sentByMe && !nameShown(l) ? otherEmail : otherName,
    email: otherEmail,
    href: `${SHARING}/links/${l.id}`,
    dashboardHref: `/patients/${l.patient_id}/dashboard`,
  };
}

// errorFor names the form that failed ('invite' or 'patient'); only that form gets the error and value.
async function renderSharing(req, res, status, { email = '', error = null, errorFor = null } = {}) {
  const links = (await listForUser(req.user.id)).map((l) => viewLink(l, req.user.id));
  return res.status(status).render('pages/sharing', {
    title: error ? 'Error: Sharing' : 'Sharing',
    outgoing: links.filter((l) => l.mine),
    incoming: links.filter((l) => !l.mine),
    isClinician: req.user.role === 'clinician',
    email,
    error,
    errorFor,
  });
}

export async function showSharing(req, res, next) {
  try {
    return await renderSharing(req, res, 200);
  } catch (err) {
    return next(err);
  }
}

// The reply is the same whether or not a link was created: unknown email, disabled account, your own
// email, or someone already invited (no account discovery). Only a malformed email is a 422.
export async function sendInvite(req, res, next) {
  try {
    const { ok, email } = readInvite(req);
    if (!ok) return await renderSharing(req, res, 422, { email, error: COPY.email, errorFor: 'invite' });
    await invite(req.user.id, email);
    req.flash('success', INVITE_SENT);
    return res.redirect(303, SHARING);
  } catch (err) {
    return next(err);
  }
}

// R55 (T-025): a clinician sends a care link to a patient. The router checks the role first; the
// clinician is always req.user.id. Same one-reply rule as sendInvite.
export async function sendPatientInvite(req, res, next) {
  try {
    const { ok, email } = readInvite(req);
    if (!ok) return await renderSharing(req, res, 422, { email, error: COPY.email, errorFor: 'patient' });
    await requestCare(req.user.id, email);
    req.flash('success', REQUEST_SENT);
    return res.redirect(303, SHARING);
  } catch (err) {
    return next(err);
  }
}

// accept, decline, cancel, revoke. Every 0-row case (wrong person, wrong state, a repeat) is a quiet 303.
export function changeLink(action) {
  return async (req, res, next) => {
    try {
      if (await transition(action, req.linkId, req.user.id)) req.flash('success', DONE[action]);
      return res.redirect(303, SHARING);
    } catch (err) {
      return next(err);
    }
  };
}

const HISTORY_TEXT = {
  pending: 'Invite sent',
  accepted: 'Invite accepted',
  declined: 'Invite declined',
  cancelled: 'Invite cancelled',
  revoked: 'Sharing stopped',
};

export async function showLink(req, res, next) {
  try {
    const link = await getForUser(req.linkId, req.user.id);
    if (!link) return notFound(req, res, next);
    const zone = safeZone(await getTimezone(req.user.id));
    const when = (d) => formatter(zone, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
    const view = viewLink(link, req.user.id);
    const who = (id) => {
      if (id === req.user.id) return 'You';
      // The other person on the link, under the same name rule as the list (T-025).
      if (id === link.patient_id || id === link.caregiver_id) return view.name;
      return 'Deleted account';
    };
    return res.render('pages/care-link', {
      title: 'Sharing history',
      link: view,
      zone,
      history: link.history.map((h) => ({ what: HISTORY_TEXT[h.to_status], who: who(h.changed_by), when: when(h.changed_at) })),
    });
  } catch (err) {
    return next(err);
  }
}
