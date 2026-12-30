// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Where to go after signing in. `/signin?next=/send?to=bob` comes from the
// shell (and could come from anyone who writes a link), so only a path on
// this site is honoured: never another website, never the sign-in page again.

export const AFTER_SIGN_IN = '/';

/** A same-origin path (with its query and hash) from `value`, or null. */
export function safeNext(value, origin = globalThis.location?.origin ?? 'http://localhost') {
  if (typeof value !== 'string' || value.length > 2000) return null;
  // One leading slash, then not another slash or a backslash ("//evil.example", "/\evil.example").
  if (!/^\/(?![/\\])/.test(value) || /[\\\u0000-\u001f]/.test(value)) return null;
  let url;
  try {
    url = new URL(value, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  if (url.pathname === '/signin' || url.pathname === '/signin.html') return null;
  return url.pathname + url.search + url.hash;
}
