import { Router } from 'express';
import {
  requireArticleId,
  showArticles,
  showArticle,
  showSaved,
  showRecommended,
  recommendAction,
  unrecommendAction,
  mark,
  newArticle,
  createArticleAction,
  editArticle,
  updateArticleAction,
  deleteArticleAction,
} from '../controllers/articlesController.js';
import { requireLogin, requireRole } from '../middleware/auth.js';
import { articleRules } from '../middleware/validation/articles.js';

// R43–R54 (T-023, T-024). Full paths, no mount prefix (test-db/auth.test.js reads them).
// The admin routes are outside /admin, so the /admin gate does not cover them: adminOnly runs FIRST on
// each one, before any id check or validation. A new admin route here must start with adminOnly too.
// Fixed paths come before /articles/:slug; their names are reserved slugs (validation/articles.js).
const router = Router();
const adminOnly = requireRole('admin');

router.get('/articles', showArticles);
router.get('/articles/saved', requireLogin, showSaved);
router.get('/articles/recommended', requireLogin, showRecommended);
router.get('/articles/create', adminOnly, newArticle);
router.post('/articles/create', adminOnly, articleRules, createArticleAction);
router.get('/articles/:articleId/edit', adminOnly, requireArticleId, editArticle);
router.post('/articles/:articleId/edit', adminOnly, requireArticleId, articleRules, updateArticleAction);
router.post('/articles/:articleId/delete', adminOnly, requireArticleId, deleteArticleAction);
for (const action of ['save', 'unsave', 'like', 'unlike']) {
  router.post(`/articles/:articleId/${action}`, requireLogin, requireArticleId, mark(action));
}
// T-024: clinician recommendations (R52; the role check first) and the patient's Remove (R54).
router.post('/articles/:articleId/recommend', requireRole('clinician'), requireArticleId, recommendAction);
router.post('/articles/:articleId/unrecommend', requireLogin, requireArticleId, unrecommendAction);
router.get('/articles/:slug', showArticle);

export default router;
