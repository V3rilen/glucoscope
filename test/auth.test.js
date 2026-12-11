// T-015 unit tests that need no database: config, validation, model limits,
// flash middleware, and that importing the app is quiet under the tripwire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './helpers/db.js';
import { takeTripwireHits } from './setup.js';
import { readSessionSecret, SESSION_SECRET_PLACEHOLDER } from '../src/config.js';
import { flash } from '../src/middleware/flash.js';
import { createUser, verifyLogin, DUMMY_HASH } from '../src/models/userModel.js';
import { registerRules, readResult, COPY } from '../src/middleware/validation/auth.js';
import { requireLogin, requireGuest } from '../src/middleware/auth.js';
import bcrypt from 'bcryptjs';
import path from 'node:path';
import { inspect } from 'node:util';
import { Liquid } from 'liquidjs';

test('readSessionSecret rejects unset, 31 characters and the placeholder, and accepts 32', () => {
  for (const bad of [undefined, '', 'a'.repeat(31), SESSION_SECRET_PLACEHOLDER]) {
    assert.throws(() => readSessionSecret({ SESSION_SECRET: bad }), (e) => /Next:/.test(e.message) && (!bad || !e.message.includes(bad) || bad === SESSION_SECRET_PLACEHOLDER));
  }
  assert.equal(readSessionSecret({ SESSION_SECRET: 'c'.repeat(32) }), 'c'.repeat(32));
});

test('importing the app opens no database connection and starts no prune timer', async () => {
  await import('../src/app.js');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(takeTripwireHits(), 0);
});

test('DUMMY_HASH is a cost-12 bcryptjs hash', () => {
  assert.match(DUMMY_HASH, /^\$2b\$12\$.{53}$/);
  assert.equal(bcrypt.getRounds(DUMMY_HASH), 12);
});

test('createUser refuses 73 bytes with zero queries and accepts exactly 72 (AC2)', async (t) => {
  const calls = fakeDb(t, async () => ({ rows: [{ id: 1 }], rowCount: 1 }));
  await assert.rejects(createUser({ email: 'a@example.test', password: 'a'.repeat(73), displayName: 'A' }), RangeError);
  await assert.rejects(createUser({ email: 'a@example.test', password: 'a'.repeat(7), displayName: 'A' }), RangeError);
  assert.equal(calls.length, 0);
  assert.equal(await createUser({ email: 'a@example.test', password: 'a'.repeat(72), displayName: 'A' }), 1);
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].text.includes('a@example.test'));
});

test('createUser rethrows database errors with only the code and constraint (I9)', async (t) => {
  fakeDb(t, async () => {
    const err = new Error('value "secret@example.test" too long');
    err.code = '23514';
    err.detail = 'Failing row contains (secret@example.test)';
    throw err;
  });
  await assert.rejects(createUser({ email: 'secret@example.test', password: 'password123', displayName: 'A' }), (e) => {
    assert.equal(e.code, '23514');
    assert.ok(!JSON.stringify({ m: e.message, d: e.detail }).includes('secret@example.test'));
    return true;
  });
});

test('verifyLogin runs compare once for an unknown email against DUMMY_HASH', async (t) => {
  fakeDb(t, async () => ({ rows: [], rowCount: 0 }));
  const spy = t.mock.method(bcrypt, 'compare');
  assert.equal(await verifyLogin('ghost@example.test', 'password123'), null);
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(spy.mock.calls[0].arguments[1], DUMMY_HASH);
});

async function validate(body) {
  const req = { body };
  for (const rule of registerRules) await rule.run(req);
  return readResult(req);
}

test('validation copy and byte limits (AC2)', async () => {
  const ok = { email: ' a@example.test ', displayName: ' Ann ', password: 'Test-Pass#42', confirmPassword: 'Test-Pass#42' };
  const good = await validate(ok);
  assert.ok(good.ok);
  assert.deepEqual(good.values, { email: 'a@example.test', displayName: 'Ann' });
  assert.equal((await validate({ ...ok, password: '€'.repeat(25), confirmPassword: '€'.repeat(25) })).errors.password, COPY.password);
  assert.equal((await validate({ ...ok, confirmPassword: 'x' })).errors.confirmPassword, "Passwords don't match.");
  assert.equal((await validate({ ...ok, email: ['a@b.c', 'd'] })).errors.email, COPY.email);
  assert.equal((await validate({})).ok, false);
});

function fakeReqRes({ method = 'GET', session = {}, statusCode = 200 } = {}) {
  const rendered = [];
  const req = { method, session };
  const res = {
    locals: {},
    statusCode,
    render(view, options, cb) {
      rendered.push({ view, flash: this.locals.flash });
      if (typeof options === 'function') options();
      else if (cb) cb();
    },
  };
  flash(req, res, () => {});
  return { req, res, rendered };
}

test('flash: shown once, not consumed by HEAD or 4xx/5xx renders, unknown type throws (AC12a)', () => {
  const a = fakeReqRes();
  a.req.flash('success', 'Done.');
  assert.throws(() => a.req.flash('warning', 'x'), TypeError);
  a.res.render('v');
  assert.deepEqual(a.rendered[0].flash, [{ type: 'success', message: 'Done.' }]);
  assert.equal(a.req.session.flash, undefined);

  const head = fakeReqRes({ method: 'HEAD' });
  head.req.flash('info', 'Keep.');
  head.res.render('v');
  assert.equal(head.req.session.flash.length, 1);

  const err = fakeReqRes({ statusCode: 404 });
  err.req.flash('info', 'Keep.');
  err.res.render('pages/error');
  assert.equal(err.req.session.flash.length, 1);

  const empty = fakeReqRes();
  empty.res.render('v', () => {});
  assert.deepEqual(empty.rendered[0].flash, []);
});

test('flash reads the current session at render time (regenerate replaces it)', () => {
  const x = fakeReqRes();
  x.req.session = { flash: [{ type: 'info', message: 'New session.' }] };
  x.res.render('v');
  assert.equal(x.rendered[0].flash[0].message, 'New session.');
});

test('requireLogin and requireGuest redirect codes (§ 3)', () => {
  const run = (mw, req) => {
    const out = {};
    mw({ session: {}, flash: (...a) => { out.flash = a; }, ...req }, { redirect: (...a) => { out.redirect = a; } }, () => { out.next = true; });
    return out;
  };
  assert.deepEqual(run(requireLogin, { method: 'GET' }).redirect, [302, '/login']);
  assert.ok(run(requireLogin, { method: 'GET' }).flash);
  for (const method of ['POST', 'HEAD']) {
    const o = run(requireLogin, { method });
    assert.deepEqual(o.redirect, [303, '/login']);
    assert.equal(o.flash, undefined);
  }
  assert.ok(run(requireLogin, { method: 'GET', user: { id: 1 } }).next);
  assert.deepEqual(run(requireGuest, { method: 'GET', user: { id: 1 } }).redirect, [302, '/dashboard']);
  assert.deepEqual(run(requireGuest, { method: 'POST', user: { id: 1 } }).redirect, [303, '/dashboard']);
});

test('the flash partial escapes HTML and uses role alert for errors, status otherwise (AC12a)', async () => {
  const views = path.join(import.meta.dirname, '../src/views');
  const liquid = new Liquid({ root: views, partials: path.join(views, 'partials'), extname: '.liquid', outputEscape: 'escape' });
  const html = await liquid.renderFile('partials/flash', {
    flash: [{ type: 'info', message: '<script>alert(1)</script>' }, { type: 'error', message: 'Bad.' }],
  });
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.match(html, /role="status"[^>]*>&lt;script/);
  assert.match(html, /role="alert"[^>]*>Bad\./);
  assert.equal((await liquid.renderFile('partials/flash', {})).trim(), '');
});

test('the session store errorLog and pool listener log a label and code only (AC14, I9)', async (t) => {
  const { storeOptions, storePool } = await import('../src/models/sessionStore.js');
  const lines = [];
  t.mock.method(console, 'error', (...a) => lines.push(a.map((x) => inspect(x, { depth: 5 })).join(' ')));
  const err = Object.assign(new Error('SENTINEL-message'), { code: '57P01', detail: 'SENTINEL-detail' });
  storeOptions.errorLog('Failed to prune sessions:', err);
  storePool.emit('error', err);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Failed to prune sessions.*57P01/);
  assert.match(lines[1], /idle pool client.*57P01/);
  for (const line of lines) assert.ok(!line.includes('SENTINEL'), line);
});
