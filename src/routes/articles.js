import { Router } from 'express';
import {
  requireArticleId,
  showArticles,
  showArticle,
  showSaved,
  mark,
  newArticle,
  createArticleAction,
  editArticle,
  updateArticleAction,
  deleteArticleAction,
} from '../controllers/articlesController.js';
import { requireLogin, requireRole } from '../middleware/auth.js';
import { articleRules } from '../middleware/validation/articles.js';

// R43–R51 (T-023). Full paths, no mount prefix (test-db/auth.test.js reads them).
// The admin routes are outside /admin, so the /admin gate does not cover them: adminOnly runs FIRST on
// each one, before any id check or validation. A new admin route here must start with adminOnly too.
// Fixed paths come before /articles/:slug; their names are reserved slugs (validation/articles.js).
const router = Router();
const adminOnly = requireRole('admin');

router.get('/articles', showArticles);
router.get('/articles/saved', requireLogin, showSaved);
router.get('/articles/create', adminOnly, newArticle);
router.post('/articles/create', adminOnly, articleRules, createArticleAction);
router.get('/articles/:articleId/edit', adminOnly, requireArticleId, editArticle);
router.post('/articles/:articleId/edit', adminOnly, requireArticleId, articleRules, updateArticleAction);
router.post('/articles/:articleId/delete', adminOnly, requireArticleId, deleteArticleAction);
for (const action of ['save', 'unsave', 'like', 'unlike']) {
  router.post(`/articles/:articleId/${action}`, requireLogin, requireArticleId, mark(action));
}
router.get('/articles/:slug', showArticle);

export default router;
