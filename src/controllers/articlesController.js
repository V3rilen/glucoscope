import {
  listArticles,
  getBySlug,
  getById,
  getPublishedSlug,
  createArticle,
  updateArticle,
  deleteArticle,
  addMark,
  removeMark,
  listSaved,
  recommend,
  unrecommend,
  listRecommended,
} from '../models/articleModel.js';
import { listAcceptedPatients } from '../models/careLinkModel.js';
import { getTimezone } from '../models/userModel.js';
import { notFound } from '../middleware/errorHandler.js';
import { COPY, SLUG_PATTERN, readArticle } from '../middleware/validation/articles.js';
import { formatter, safeZone } from '../lib/time.js';
import { renderMarkdown } from '../lib/markdown.js';

// R43–R54 (T-023, T-024). Anyone reads published articles; signed-in users save and like them; admins write;
// clinicians recommend them to linked patients.
// The admin view depends only on req.user.role === 'admin' (from loadUser), never on the request.
// Flashes are fixed copy (I10).

const MAX_INT = 2147483647;
const LIST = '/articles';
const isAdmin = (req) => req.user?.role === 'admin';
const isClinician = (req) => req.user?.role === 'clinician';
const ID_PATTERN = /^[1-9]\d{0,9}$/;
const toId = (raw) => (typeof raw === 'string' && ID_PATTERN.test(raw) && Number(raw) <= MAX_INT ? Number(raw) : null);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Dates in the viewer's zone when signed in, else the site's default zone (users.timezone default).
async function dateFormatter(req) {
  const zone = req.user ? safeZone(await getTimezone(req.user.id)) : 'America/Denver';
  return formatter(zone, { year: 'numeric', month: 'long', day: 'numeric' });
}

// :articleId is an integer id; anything else is the normal 404, with no query.
export function requireArticleId(req, res, next) {
  const id = toId(req.params.articleId);
  if (id === null) return notFound(req, res, next);
  req.articleId = id;
  return next();
}

// R43
export async function showArticles(req, res, next) {
  try {
    const admin = isAdmin(req);
    const [rows, fmt] = await Promise.all([listArticles({ includeDrafts: admin }), dateFormatter(req)]);
    return res.render('pages/articles', {
      title: 'Articles',
      isAdmin: admin,
      signedIn: Boolean(req.user),
      articles: rows.map((a) => ({
        title: a.title,
        href: `${LIST}/${a.slug}`,
        isDraft: a.status === 'draft',
        updated: fmt.format(a.updated_at),
        likes: plural(a.like_count, 'like'),
        saves: plural(a.save_count, 'save'),
        editHref: admin ? `${LIST}/${a.id}/edit` : null,
      })),
    });
  } catch (err) {
    return next(err);
  }
}

// R44. A draft is a 404 for everyone but an admin.
export async function showArticle(req, res, next) {
  try {
    const slug = req.params.slug;
    if (!SLUG_PATTERN.test(slug) || slug.length > 80) return notFound(req, res, next);
    const a = await getBySlug(slug, req.user?.id ?? null);
    const admin = isAdmin(req);
    if (!a || (a.status !== 'published' && !admin)) return notFound(req, res, next);
    const published = a.status === 'published';
    // T-024: the clinician's picker; the query runs only for a clinician on a published article.
    const [fmt, patients] = await Promise.all([
      dateFormatter(req),
      isClinician(req) && published ? listAcceptedPatients(req.user.id, a.id) : null,
    ]);
    const base = `${LIST}/${a.id}`;
    return res.render('pages/article', {
      title: a.title,
      article: {
        title: a.title,
        updated: fmt.format(a.updated_at),
        likes: plural(a.like_count, 'like'),
        isDraft: a.status === 'draft',
        saved: a.saved,
        liked: a.liked,
        saveAction: `${base}/${a.saved ? 'unsave' : 'save'}`,
        likeAction: `${base}/${a.liked ? 'unlike' : 'like'}`,
      },
      bodyHtml: renderMarkdown(a.body),
      signedIn: Boolean(req.user),
      editHref: admin ? `${base}/edit` : null,
      recommend: patients && {
        action: `${base}/recommend`,
        patients: patients.map((p) => ({ id: p.id, label: `${p.display_name} (${p.email})`, recommended: p.recommended })),
        allRecommended: patients.length > 0 && patients.every((p) => p.recommended),
      },
    });
  } catch (err) {
    return next(err);
  }
}

// R46
export async function showSaved(req, res, next) {
  try {
    const [rows, fmt] = await Promise.all([listSaved(req.user.id), dateFormatter(req)]);
    return res.render('pages/articles-saved', {
      title: 'Saved articles',
      articles: rows.map((a) => ({
        title: a.title,
        href: `${LIST}/${a.slug}`,
        updated: fmt.format(a.updated_at),
        removeAction: `${LIST}/${a.id}/unsave`,
      })),
    });
  } catch (err) {
    return next(err);
  }
}

// R53 (T-024): the viewer's own recommended, published articles.
export async function showRecommended(req, res, next) {
  try {
    const [rows, fmt] = await Promise.all([listRecommended(req.user.id), dateFormatter(req)]);
    return res.render('pages/articles-recommended', {
      title: 'Recommended for you',
      articles: rows.map((a) => ({
        title: a.title,
        href: `${LIST}/${a.slug}`,
        by: a.clinician_name ?? 'Deleted account',
        when: fmt.format(a.created_at),
        removeAction: `${LIST}/${a.id}/unrecommend`,
      })),
    });
  } catch (err) {
    return next(err);
  }
}

// R52 (T-024): a clinician recommends to a linked patient. The clinician is always req.user.id; the link
// rule is in the insert. Every non-insert (repeat, no link, malformed id, draft) gets the same fixed copy.
const NOTHING_CHANGED =
  "Nothing changed. That patient may already have this article, or isn't sharing with you now. Check the Sharing page to see who is sharing with you.";

export async function recommendAction(req, res, next) {
  try {
    const patientId = toId(req.body?.patientId);
    const added = patientId !== null && (await recommend(patientId, req.user.id, req.articleId));
    if (added) req.flash('success', 'Article recommended.');
    else req.flash('info', NOTHING_CHANGED);
    const slug = await getPublishedSlug(req.articleId);
    return res.redirect(303, slug ? `${LIST}/${slug}` : LIST);
  } catch (err) {
    return next(err);
  }
}

// R54 (T-024): the patient removes one of their own. Idempotent.
export async function unrecommendAction(req, res, next) {
  try {
    if (await unrecommend(req.user.id, req.articleId)) req.flash('success', 'Removed from recommended articles.');
    return res.redirect(303, `${LIST}/recommended`);
  } catch (err) {
    return next(err);
  }
}

// R45: save, unsave, like, unlike. Idempotent; a flash only when something changed.
const MARKS = {
  save: { kind: 'save', add: true, flash: 'Article saved.' },
  unsave: { kind: 'save', add: false, flash: 'Removed from saved articles.' },
  like: { kind: 'like', add: true, flash: null },
  unlike: { kind: 'like', add: false, flash: null },
};

export function mark(action) {
  const { kind, add, flash } = MARKS[action];
  return async function markArticle(req, res, next) {
    try {
      const changed = add ? await addMark(kind, req.user.id, req.articleId) : await removeMark(kind, req.user.id, req.articleId);
      if (changed && flash) req.flash('success', flash);
      // The only other place a button posts from is the Saved list (an allowlisted value, never a URL).
      if (action === 'unsave' && req.body?.from === 'saved') return res.redirect(303, `${LIST}/saved`);
      const slug = await getPublishedSlug(req.articleId);
      return res.redirect(303, slug ? `${LIST}/${slug}` : LIST);
    } catch (err) {
      return next(err);
    }
  };
}

// R47–R51: the form, for create and edit.
// deleteTitle is the stored title (not a possibly blank submitted one) for the delete confirm.
function renderForm(res, status, { id = null, values, errors = {}, deleteTitle = null }) {
  const editing = id !== null;
  const heading = editing ? 'Edit article' : 'New article';
  return res.status(status).render('pages/article-form', {
    title: Object.keys(errors).length ? `Error: ${heading}` : heading,
    heading,
    action: editing ? `${LIST}/${id}/edit` : `${LIST}/create`,
    deleteAction: editing ? `${LIST}/${id}/delete` : null,
    deleteTitle: deleteTitle ?? values.title,
    cancelHref: LIST,
    values,
    errors,
  });
}

const EMPTY = { title: '', slug: '', status: 'draft', body: '' };

// Saves the article and returns { slug } (slug null when an edit hit 0 rows), or re-renders the form with
// 422 (invalid input, or the slug is taken) and returns null.
async function saveArticle(req, res, id, deleteTitle = null) {
  const { ok, errors, values, slug, slugDerived } = readArticle(req);
  if (!ok) {
    renderForm(res, 422, { id, values, errors, deleteTitle });
    return null;
  }
  const fields = { title: values.title, slug, body: values.body, status: values.status };
  try {
    return { slug: id === null ? await createArticle(req.user.id, fields) : await updateArticle(id, fields) };
  } catch (err) {
    if (err.code === '23505' && err.constraint === 'articles_slug_key') {
      renderForm(res, 422, { id, values, deleteTitle, errors: { slug: slugDerived ? COPY.slugTakenDerived : COPY.slugTaken } });
      return null;
    }
    throw err;
  }
}

export function newArticle(req, res) {
  return renderForm(res, 200, { values: EMPTY });
}

export async function createArticleAction(req, res, next) {
  try {
    const saved = await saveArticle(req, res, null);
    if (!saved) return undefined;
    req.flash('success', 'Article created.');
    return res.redirect(303, `${LIST}/${saved.slug}`);
  } catch (err) {
    return next(err);
  }
}

export async function editArticle(req, res, next) {
  try {
    const a = await getById(req.articleId);
    if (!a) return notFound(req, res, next);
    return renderForm(res, 200, { id: a.id, values: { title: a.title, slug: a.slug, status: a.status, body: a.body } });
  } catch (err) {
    return next(err);
  }
}

// An unknown id is a 404 before validation, so a bad form for a deleted article is not a 422.
export async function updateArticleAction(req, res, next) {
  try {
    const stored = await getById(req.articleId);
    if (!stored) return notFound(req, res, next);
    const saved = await saveArticle(req, res, req.articleId, stored.title);
    if (!saved) return undefined;
    if (!saved.slug) return notFound(req, res, next);
    req.flash('success', 'Article updated.');
    return res.redirect(303, `${LIST}/${saved.slug}`);
  } catch (err) {
    return next(err);
  }
}

// Idempotent: a repeat changes nothing and gives no message.
export async function deleteArticleAction(req, res, next) {
  try {
    if (await deleteArticle(req.articleId)) req.flash('success', 'Article deleted.');
    return res.redirect(303, LIST);
  } catch (err) {
    return next(err);
  }
}
