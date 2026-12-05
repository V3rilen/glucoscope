import { parseEntries, NotEntriesError } from '../lib/xdripEntries.js';
import { insertCgmReadings } from '../models/readingModel.js';

const NOT_ENTRIES = { error: 'expected a JSON array of entries' };

export async function postEntries(req, res, next) {
  // undefined: express.json did not run because the body was not JSON.
  if (req.body === undefined) return res.status(400).json(NOT_ENTRIES);
  let parsed;
  try {
    parsed = parseEntries(req.body);
  } catch (err) {
    if (err instanceof NotEntriesError) return res.status(400).json(NOT_ENTRIES);
    return next(err);
  }
  try {
    const inserted = await insertCgmReadings(req.uploader.id, parsed.readings);
    const duplicates = parsed.repeats + (parsed.readings.length - inserted);
    console.log(`xdrip upload user=${req.uploader.id} inserted=${inserted} duplicates=${duplicates} skipped=${parsed.skipped}`);
    return res.status(200).json({ inserted, duplicates, skipped: parsed.skipped });
  } catch (err) {
    return next(err);
  }
}

// Terminal: every other method or path under /api/v1. Logs the path only, never the
// query string (originalUrl), which a client may fill with secrets.
export function apiNotFound(req, res) {
  console.log(`api 404 ${req.method} ${JSON.stringify((req.baseUrl + req.path).slice(0, 200))}`);
  res.status(404).json({ error: 'not found' });
}

function reply(err) {
  switch (err.type) {
    case 'entity.parse.failed': return [400, 'invalid JSON'];
    case 'entity.too.large': return [413, 'request too large'];
    case 'charset.unsupported':
    case 'encoding.unsupported': return [415, 'unsupported content'];
    default: break;
  }
  const status = err.status ?? err.statusCode;
  if (status >= 400 && status < 500) return [status, 'bad request'];
  return [500, 'server error'];
}

// Never forwards to the global HTML handler, and never logs err, its message, body or
// stack (I9): a parse error's body is the uploaded readings.
// Express identifies error handlers by their four arguments, so next must stay.
export function apiErrorHandler(err, req, res, next) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const [status, error] = reply(err);
  if (status >= 500) console.error('api error', err?.code ?? 'unknown');
  res.set('Cache-Control', 'private, no-store');
  res.status(status).json({ error });
}
