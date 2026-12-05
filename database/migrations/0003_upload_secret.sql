-- The xDrip+ upload secret (T-018, ADR 0004). A credential: the column holds the lowercase hex
-- SHA-256 of the 40-char hex SHA-1 that xDrip+ sends in its api-secret header, never the secret.
-- Deterministic so it can be indexed (the lookup has no username); the secret is 128 random bits.
ALTER TABLE users ADD COLUMN upload_secret_hash text
  CONSTRAINT users_upload_secret_hash_format CHECK (upload_secret_hash ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX users_upload_secret_hash_key ON users (upload_secret_hash)
  WHERE upload_secret_hash IS NOT NULL;
