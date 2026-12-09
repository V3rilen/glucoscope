-- T-022: caregiver links. A patient invites another account; the invitee accepts or declines;
-- either person can stop an accepted link. Caregiving is a relationship, not a role.
-- Every status change is one row in care_link_history, written in the same statement as the change.

CREATE TABLE care_links (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  patient_id   integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  caregiver_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT care_links_status_check CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'revoked')),
  CONSTRAINT care_links_not_self CHECK (patient_id <> caregiver_id)
);

-- One open link per pair; an ended pair (declined, cancelled, revoked) can be invited again.
-- Consumer rule: ON CONFLICT (patient_id, caregiver_id) WHERE status IN ('pending', 'accepted'), written exactly so.
CREATE UNIQUE INDEX care_links_open_unique ON care_links (patient_id, caregiver_id)
  WHERE status IN ('pending', 'accepted');
CREATE INDEX care_links_patient_idx ON care_links (patient_id);
CREATE INDEX care_links_caregiver_idx ON care_links (caregiver_id, status);

CREATE TRIGGER care_links_set_updated_at BEFORE UPDATE ON care_links
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- from_status NULL = the invite was created. changed_by is SET NULL on delete, but deleting either
-- person on the link cascades the link and its history first.
CREATE TABLE care_link_history (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  care_link_id integer NOT NULL REFERENCES care_links (id) ON DELETE CASCADE,
  from_status  text,
  to_status    text NOT NULL,
  changed_by   integer REFERENCES users (id) ON DELETE SET NULL,
  changed_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT care_link_history_from_status_check CHECK (from_status IN ('pending', 'accepted', 'declined', 'cancelled', 'revoked')),
  CONSTRAINT care_link_history_to_status_check CHECK (to_status IN ('pending', 'accepted', 'declined', 'cancelled', 'revoked'))
);

CREATE INDEX care_link_history_link_idx ON care_link_history (care_link_id, changed_at);
CREATE INDEX care_link_history_changed_by_idx ON care_link_history (changed_by);
