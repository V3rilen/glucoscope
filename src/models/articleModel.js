import { query } from './db.js';

// Articles, saves and likes (T-023). Article content is public; who saved or liked what is shown only
// to that user, and everyone else sees counts. Counts are one correlated subquery per table (a double
// LEFT JOIN would multiply rows), and they count only published articles' rows by where they are used.

// Keep the code and constraint only (I9), like the other models; the controller matches articles_slug_key.
async function run(what, text, params) {
  try {
    return await query(text, params);
  } catch (err) {
    const out = new Error(`articles ${what} failed (${err.code ?? 'unknown'})`);
    out.code = err.code;
    out.constraint = err.constraint;
    throw out;
  }
}

const LIKES = '(SELECT count(*)::int FROM article_likes l WHERE l.article_id = a.id) AS like_count';
const SAVES = '(SELECT count(*)::int FROM article_saves s WHERE s.article_id = a.id) AS save_count';

// Newest updated first. Admins also get drafts and save counts; everyone else only published articles.
export async function listArticles({ includeDrafts }) {
  const { rows } = await run(
    'read',
    `SELECT a.id, a.title, a.slug, a.status, a.updated_at, ${LIKES}, ${SAVES}
     FROM articles a
     WHERE a.status = 'published' OR $1
     ORDER BY a.updated_at DESC, a.id DESC`,
    [includeDrafts],
  );
  return rows;
}

// One article by slug, with this user's saved/liked state (false when signed out, userId null).
export async function getBySlug(slug, userId) {
  const { rows } = await run(
    'read',
    `SELECT a.id, a.title, a.slug, a.body, a.status, a.updated_at, ${LIKES},
            EXISTS (SELECT 1 FROM article_saves s WHERE s.article_id = a.id AND s.user_id = $2) AS saved,
            EXISTS (SELECT 1 FROM article_likes l WHERE l.article_id = a.id AND l.user_id = $2) AS liked
     FROM articles a WHERE a.slug = $1`,
    [slug, userId],
  );
  return rows[0] ?? null;
}

// For the edit form.
export async function getById(id) {
  const { rows } = await run('read', 'SELECT id, title, slug, body, status FROM articles WHERE id = $1', [id]);
  return rows[0] ?? null;
}

// The slug of a published article, or null (gone or a draft): where a save or like button returns to.
export async function getPublishedSlug(id) {
  const { rows } = await run('read', "SELECT slug FROM articles WHERE id = $1 AND status = 'published'", [id]);
  return rows[0]?.slug ?? null;
}

// Throws 23505 with constraint articles_slug_key when the slug is taken.
export async function createArticle(authorId, { title, slug, body, status }) {
  const { rows } = await run(
    'write',
    'INSERT INTO articles (author_id, title, slug, body, status) VALUES ($1, $2, $3, $4, $5) RETURNING slug',
    [authorId, title, slug, body, status],
  );
  return rows[0].slug;
}

// Returns the new slug, or null (0 rows). Throws 23505 (articles_slug_key) when the slug is taken.
export async function updateArticle(id, { title, slug, body, status }) {
  const { rows } = await run(
    'write',
    'UPDATE articles SET title = $2, slug = $3, body = $4, status = $5 WHERE id = $1 RETURNING slug',
    [id, title, slug, body, status],
  );
  return rows[0]?.slug ?? null;
}

// Saves and likes go with it (CASCADE). Returns true when a row was deleted.
export async function deleteArticle(id) {
  const { rowCount } = await run('write', 'DELETE FROM articles WHERE id = $1', [id]);
  return rowCount === 1;
}

const TABLES = { save: 'article_saves', like: 'article_likes' };

// Save or like a published article. Returns true only when a row was inserted (not a repeat, a draft or gone).
export async function addMark(kind, userId, articleId) {
  const { rowCount } = await run(
    'write',
    `INSERT INTO ${TABLES[kind]} (user_id, article_id)
     SELECT $1, id FROM articles WHERE id = $2 AND status = 'published'
     ON CONFLICT (user_id, article_id) DO NOTHING`,
    [userId, articleId],
  );
  return rowCount === 1;
}

// Returns true when a row was deleted.
export async function removeMark(kind, userId, articleId) {
  const { rowCount } = await run('write', `DELETE FROM ${TABLES[kind]} WHERE user_id = $1 AND article_id = $2`, [
    userId,
    articleId,
  ]);
  return rowCount === 1;
}

// This user's saved, published articles, newest saved first.
export async function listSaved(userId) {
  const { rows } = await run(
    'read',
    `SELECT a.id, a.title, a.slug, a.updated_at
     FROM article_saves s JOIN articles a ON a.id = s.article_id
     WHERE s.user_id = $1 AND a.status = 'published'
     ORDER BY s.created_at DESC, a.id DESC`,
    [userId],
  );
  return rows;
}

// T-024: clinician recommendations. $2 (the clinician) is always req.user.id. The link rule is in the
// insert's WHERE: an accepted link from an active patient to this clinician, and a published article.
// Returns true only when a row was inserted (false: a repeat, no such link, or a draft or gone).
export async function recommend(patientId, clinicianId, articleId) {
  const { rowCount } = await run(
    'write',
    `INSERT INTO article_recommendations (patient_id, article_id, clinician_id)
     SELECT l.patient_id, a.id, l.caregiver_id
     FROM care_links l JOIN users p ON p.id = l.patient_id JOIN articles a ON a.id = $3
     WHERE l.patient_id = $1 AND l.caregiver_id = $2 AND l.status = 'accepted' AND p.is_active
       AND a.status = 'published'
     ON CONFLICT (patient_id, article_id) DO NOTHING`,
    [patientId, clinicianId, articleId],
  );
  return rowCount === 1;
}

// The patient removes one of their own. Returns true when a row was deleted.
export async function unrecommend(patientId, articleId) {
  const { rowCount } = await run('write', 'DELETE FROM article_recommendations WHERE patient_id = $1 AND article_id = $2', [
    patientId,
    articleId,
  ]);
  return rowCount === 1;
}

// This patient's recommended, published articles, newest first, with the recommender's name (null: deleted).
export async function listRecommended(patientId) {
  const { rows } = await run(
    'read',
    `SELECT a.id, a.title, a.slug, r.created_at, c.display_name AS clinician_name
     FROM article_recommendations r
     JOIN articles a ON a.id = r.article_id
     LEFT JOIN users c ON c.id = r.clinician_id
     WHERE r.patient_id = $1 AND a.status = 'published'
     ORDER BY r.created_at DESC, a.id DESC`,
    [patientId],
  );
  return rows;
}
