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
} from '../models/articleModel.js';
import { getTimezone } from '../models/userModel.js';
import { notFound } from '../middleware/errorHandler.js';
import { COPY, SLUG_PATTERN, readArticle } from '../middleware/validation/articles.js';
import { formatter, safeZone } from '../lib/time.js';
import { renderMarkdown } from '../lib/markdown.js';

// R43–R51 (T-023). Anyone reads published articles; signed-in users save and like them; admins write.
// The admin view depends only on req.user.role === 'admin' (from loadUser), never on the request.
// Flashes are fixed copy (I10).

const MAX_INT = 2147483647;
const LIST = '/articles';
const isAdmin = (req) => req.user?.role === 'admin';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Dates in the viewer's zone when signed in, else the site's default zone (users.timezone default).
async function dateFormatter(req) {
  const zone = req.user ? safeZone(await getTimezone(req.user.id)) : 'America/Denver';
  return formatter(zone, { year: 'numeric', month: 'long', day: 'numeric' });
}

// :articleId is an integer id; anything else is the normal 404, with no query.
export function requireArticleId(req, res, next) {
  const raw = req.params.articleId;
  if (typeof raw === 'string' && /^[1-9]\d{0,9}$/.test(raw) && Number(raw) <= MAX_INT) {
    req.articleId = Number(raw);
    return next();
  }
  return notFound(req, res, next);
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
    const fmt = await dateFormatter(req);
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
