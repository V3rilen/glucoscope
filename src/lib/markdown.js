import MarkdownIt from 'markdown-it';

// T-023: article bodies are Markdown written by admins. This is the XSS boundary for the one `| raw`
// in the app (src/views/pages/article.liquid; contracts.md I2). Changing any option here is a
// Risky-tier security change.
// - html: false   → any HTML the admin types is escaped, never passed through.
// - validateLink  → markdown-it's default refuses javascript:, vbscript:, file: and data: links
//                   (except data:image/gif|png|jpeg|webp, which can't run script).
// - image off     → a page never loads a third-party URL.
// - linkify off   → only explicit [text](url) links become links.
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
md.disable('image');

const defaultLinkOpen = md.renderer.rules.link_open ?? ((tokens, i, options, env, self) => self.renderToken(tokens, i, options));
md.renderer.rules.link_open = (tokens, i, options, env, self) => {
  tokens[i].attrSet('rel', 'noopener noreferrer');
  return defaultLinkOpen(tokens, i, options, env, self);
};

export function renderMarkdown(source) {
  return md.render(source);
}
