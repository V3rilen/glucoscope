import { readSessionSecret } from './src/config.js';
import { DatabaseStartupError, waitForDatabase } from './src/models/db.js';

const port = process.env.PORT || 3000;

try {
  // Fail on a bad secret before touching the database or loading the app.
  readSessionSecret(process.env);
  const { default: app } = await import('./src/app.js');
  await waitForDatabase();
  app.listen(port, (err) => {
    if (err) throw err;
    console.log(`Glucoscope listening on port ${port}`);
  });
} catch (err) {
  if (err instanceof DatabaseStartupError || err.message?.startsWith('SESSION_SECRET')) console.error(err.message);
  else console.error(`Could not start the server (${err?.code ?? err?.name ?? 'unknown'}). Next: start the database with npm run db:up, or check the error code above.`);
  process.exitCode = 1;
}
