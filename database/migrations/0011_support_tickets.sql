-- T-028: support tickets. Any signed-in user files a bug report, feature request or help request;
-- admins reply and move it open → in_progress → completed | wont_complete. No person is assigned.
-- Every status change is one row in ticket_history, written in the same statement as the change.

CREATE TABLE support_tickets (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  category   text NOT NULL,
  subject    text NOT NULL,
  status     text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_tickets_category_check CHECK (category IN ('bug', 'feature', 'help')),
  CONSTRAINT support_tickets_subject_length CHECK (char_length(subject) BETWEEN 1 AND 150),
  CONSTRAINT support_tickets_status_check CHECK (status IN ('open', 'in_progress', 'completed', 'wont_complete'))
);

-- Double-submit guard: one active ticket per user, category and subject.
-- Consumer rule: ON CONFLICT (user_id, category, subject) WHERE status IN ('open', 'in_progress'), written exactly so.
-- No status change can hit it: open → in_progress updates the same row, closed rows leave the index, and there is no reopen.
CREATE UNIQUE INDEX support_tickets_active_once ON support_tickets (user_id, category, subject)
  WHERE status IN ('open', 'in_progress');
CREATE INDEX support_tickets_user_idx ON support_tickets (user_id, created_at DESC);
CREATE INDEX support_tickets_status_idx ON support_tickets (status, created_at DESC);

CREATE TRIGGER support_tickets_set_updated_at BEFORE UPDATE ON support_tickets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The ticket's description is its first message. A deleted author's replies stay ("Deleted account").
CREATE TABLE ticket_messages (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id  integer NOT NULL REFERENCES support_tickets (id) ON DELETE CASCADE,
  author_id  integer REFERENCES users (id) ON DELETE SET NULL,
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_messages_body_length CHECK (char_length(body) BETWEEN 1 AND 5000)
);

CREATE INDEX ticket_messages_ticket_idx ON ticket_messages (ticket_id, created_at);
CREATE INDEX ticket_messages_author_idx ON ticket_messages (author_id);
-- Double-submit guard, as day_comments_once; md5 keeps a 5000-character body under btree's size limit.
-- NULLS DISTINCT (the default), so setting author_id NULL on an account delete can never clash.
-- Consumer rule: ON CONFLICT (ticket_id, author_id, md5(body)) DO NOTHING.
CREATE UNIQUE INDEX ticket_messages_once ON ticket_messages (ticket_id, author_id, md5(body));

-- from_status NULL = the ticket was filed.
CREATE TABLE ticket_history (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id   integer NOT NULL REFERENCES support_tickets (id) ON DELETE CASCADE,
  from_status text,
  to_status   text NOT NULL,
  changed_by  integer REFERENCES users (id) ON DELETE SET NULL,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_history_from_status_check CHECK (from_status IN ('open', 'in_progress', 'completed', 'wont_complete')),
  CONSTRAINT ticket_history_to_status_check CHECK (to_status IN ('open', 'in_progress', 'completed', 'wont_complete'))
);

CREATE INDEX ticket_history_ticket_idx ON ticket_history (ticket_id, changed_at);
CREATE INDEX ticket_history_changed_by_idx ON ticket_history (changed_by);
