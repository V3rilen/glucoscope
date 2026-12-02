export const MIGRATION_LOCK_KEY = 739184203;

export async function withMigrationLock(client, fn) {
  const first = await client.query("SELECT pg_try_advisory_lock($1) AS locked", [MIGRATION_LOCK_KEY]);
  if (!first.rows[0].locked) {
    console.log("Waiting for another db:* run to finish...");
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
  }
  let original;
  try {
    return await fn();
  } catch (err) {
    original = err;
    throw err;
  } finally {
    try {
      const unlocked = await client.query("SELECT pg_advisory_unlock($1) AS unlocked", [MIGRATION_LOCK_KEY]);
      if (!unlocked.rows[0].unlocked) throw new Error("migration advisory lock was not held");
    } catch (err) {
      if (!original) throw err;
      console.error("Database error (migration lock cleanup)", err?.code ?? "unknown");
    }
  }
}
