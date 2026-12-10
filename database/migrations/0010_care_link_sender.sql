-- T-025: who sent a care-link invite. A patient invites a caregiver ('patient'); a clinician sends a
-- care link to a patient ('caregiver'). The recipient answers (accept, decline) and the sender can
-- cancel (src/models/careLinkModel.js). The constant default fills every existing row with 'patient',
-- which is what they all are, and stays so the previous app's inserts remain correct.

ALTER TABLE care_links
  ADD COLUMN invited_by text NOT NULL DEFAULT 'patient'
  CONSTRAINT care_links_invited_by_check CHECK (invited_by IN ('patient', 'caregiver'));
