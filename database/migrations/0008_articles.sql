-- T-023: articles written by admins (Markdown source), read by anyone once published,
-- and saved or liked by signed-in users. Article content is public site content, not health data.
-- Who saved or liked what is personal: shown only to that user; everyone else sees counts.

CREATE TABLE articles (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- SET NULL: an admin's articles outlive their account.
  author_id  integer REFERENCES users (id) ON DELETE SET NULL,
  title      text NOT NULL,
  slug       text NOT NULL,
  body       text NOT NULL,
  status     text NOT NULL DEFAULT 'draft',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT articles_slug_key UNIQUE (slug),
  CONSTRAINT articles_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 80),
  CONSTRAINT articles_title_length CHECK (char_length(title) BETWEEN 1 AND 150),
  CONSTRAINT articles_body_length CHECK (char_length(body) BETWEEN 1 AND 20000),
  CONSTRAINT articles_status_check CHECK (status IN ('draft', 'published'))
);

CREATE INDEX articles_author_id_idx ON articles (author_id);

CREATE TRIGGER articles_set_updated_at BEFORE UPDATE ON articles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Consumer rule: INSERT ... ON CONFLICT (user_id, article_id) DO NOTHING, so every button is idempotent.
CREATE TABLE article_saves (
  user_id    integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  article_id integer NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, article_id)
);

CREATE INDEX article_saves_article_id_idx ON article_saves (article_id);

CREATE TABLE article_likes (
  user_id    integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  article_id integer NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, article_id)
);

CREATE INDEX article_likes_article_id_idx ON article_likes (article_id);
