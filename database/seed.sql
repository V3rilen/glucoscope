-- Default data the app needs to run. Safe to rerun (ADR 0002 section 4).
-- No accounts are created here.

INSERT INTO roles (name) VALUES ('admin'), ('clinician'), ('user')
ON CONFLICT (name) DO NOTHING;

-- Column defaults hold the starting values: mg/dL, target 70-180, urgent 54/250, registration open.
INSERT INTO site_settings (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- Starting event types, added only while the table is empty, so a renamed one is not recreated.
INSERT INTO event_types (name, unit)
SELECT v.name, v.unit
FROM (VALUES ('Carbs', 'g'), ('Insulin', 'u'), ('Exercise', 'min')) AS v (name, unit)
WHERE NOT EXISTS (SELECT 1 FROM event_types);
