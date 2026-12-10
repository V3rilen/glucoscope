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

-- T-023: the first help article, added only while there are no articles (so a deleted one is not
-- recreated while others exist; if every article is deleted, a rerun adds this one again).
INSERT INTO articles (title, slug, status, body)
SELECT 'Connect xDrip+ to Glucoscope', 'connect-xdrip-to-glucoscope', 'published', $md$Glucoscope can receive readings from **xDrip+** on your Android phone. xDrip+ sends each reading to your account as it arrives.

## 1. Create an upload secret

1. Sign in and open [your account page](/account).
2. Under **xDrip+ uploads**, choose **Create upload secret**.
3. Glucoscope shows your **xDrip+ Base URL** once. Keep the page open for the next step.

If you lose the address, choose **Replace upload secret** on your account page. The old address stops working right away.

## 2. Set up xDrip+

1. In xDrip+, open **Settings → Cloud Upload → Nightscout Sync (REST-API)**.
2. Turn on **Enabled**.
3. Paste the address into **Base URL**.
4. Turn off uploading treatments and device status.

The address must be one your phone can reach. If it shows `localhost` or `YOUR-SITE`, replace that part with your site's public address and keep the rest unchanged.

## 3. Check it works

Open your [dashboard](/dashboard). A new reading should appear within about five minutes.
$md$
WHERE NOT EXISTS (SELECT 1 FROM articles);
