import { Client } from "pg";
import { assertTestDatabase } from "../../database/lib/guards.js";

export async function connectTestDatabase(env = process.env) {
  const client = new Client({ connectionString: env.TEST_DATABASE_URL });
  await client.connect();
  await assertTestDatabase(client, env);
  return client;
}

export async function freshSchema(client, env = process.env) {
  await assertTestDatabase(client, env);
  await client.query("DROP SCHEMA public CASCADE");
  await client.query("CREATE SCHEMA public");
}
