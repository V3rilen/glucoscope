import session from 'express-session';
import { store } from '../models/sessionStore.js';

export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function createSession(secret) {
  return session({
    name: 'glucoscope.sid',
    secret,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax', // explicit, never omitted (ADR 0003)
      secure: process.env.NODE_ENV === 'production',
      maxAge: SESSION_MAX_AGE_MS,
    },
  });
}

// Promise wrappers so a failure reaches the error handler.
export const regenerate = (req) => new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));
export const save = (req) => new Promise((resolve, reject) => req.session.save((e) => (e ? reject(e) : resolve())));
