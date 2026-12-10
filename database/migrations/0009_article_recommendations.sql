-- T-024: a clinician recommends a published article to a patient with an accepted care link.
-- One row per patient and article, from whichever clinician recommended it first; the patient's
-- Remove deletes the row, so it can be recommended again. Personal data, not health data.

CREATE TABLE article_recommendations (
  -- CASCADE: the patient's list goes with their account.
  patient_id   integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- CASCADE: a deleted article's recommendations go with it (owner, 2026-12-10).
  article_id   integer NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  -- SET NULL: the patient keeps it, shown as "Deleted account".
  clinician_id integer REFERENCES users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (patient_id, article_id)
);

CREATE INDEX article_recommendations_article_id_idx ON article_recommendations (article_id);
CREATE INDEX article_recommendations_clinician_id_idx ON article_recommendations (clinician_id);
