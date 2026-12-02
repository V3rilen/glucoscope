import app from './src/app.js';
import { DatabaseStartupError, waitForDatabase } from './src/models/db.js';

const port = process.env.PORT || 3000;

try {
  await waitForDatabase();
  app.listen(port, (err) => {
    if (err) throw err;
    console.log(`Glucoscope listening on port ${port}`);
  });
} catch (err) {
  console.error(err instanceof DatabaseStartupError ? err.message : "Could not start the server. Next: start the database with npm run db:up");
  process.exitCode = 1;
}
