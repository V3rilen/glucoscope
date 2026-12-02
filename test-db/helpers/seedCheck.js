// A static check that seed SQL never writes to users or session (ADR 0002: those
// rows are created by the app, never seeded). Comments are stripped first. Table
// names may be quoted and schema-qualified: users, "users", public.users,
// public."users", "public"."users".
const TABLE = String.raw`(?:"?public"?\s*\.\s*)?"?(users|session)"?(?![\w$])`;
const FORMS = [
  String.raw`INSERT\s+INTO\s+${TABLE}`,
  String.raw`UPDATE\s+(?:ONLY\s+)?${TABLE}`,
  String.raw`DELETE\s+FROM\s+(?:ONLY\s+)?${TABLE}`,
  String.raw`TRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?${TABLE}`,
  String.raw`COPY\s+${TABLE}`,
  String.raw`MERGE\s+INTO\s+(?:ONLY\s+)?${TABLE}`,
];
const PATTERN = new RegExp(String.raw`(?<![\w$])(?:${FORMS.join("|")})`, "gi");

export function findForbiddenSeedWrites(sql) {
  const code = sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
  return [...code.matchAll(PATTERN)].map((match) => match[0]);
}
