-- T-022: comments on one day of a patient's data, by the patient or an accepted caregiver.
-- comment_date is a calendar date in the patient's time zone. body is sensitive health data (I8).
-- author_id is SET NULL when the author's account is deleted, so the patient keeps the comment.

CREATE TABLE day_comments (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  patient_id   integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  author_id    integer REFERENCES users (id) ON DELETE SET NULL,
  comment_date date NOT NULL,
  body         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT day_comments_body_length CHECK (char_length(body) BETWEEN 1 AND 1000)
);

CREATE INDEX day_comments_patient_date_idx ON day_comments (patient_id, comment_date);
CREATE INDEX day_comments_author_idx ON day_comments (author_id);

-- One comment per author, day and text, so a double-clicked Add stores one row. md5 keeps the key
-- small (a 1000-character body can pass the btree size limit).
-- Consumer rule: ON CONFLICT (patient_id, author_id, comment_date, md5(body)) DO NOTHING.
CREATE UNIQUE INDEX day_comments_once ON day_comments (patient_id, author_id, comment_date, md5(body));

CREATE TRIGGER day_comments_set_updated_at BEFORE UPDATE ON day_comments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
