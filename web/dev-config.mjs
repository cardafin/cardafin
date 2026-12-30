// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Is this the development console?" Every page asks, to show the Dev menu,
// the built-in test wallet, the fixed sign-in code. Asked here, once a page.
//
// The address is /dev-tools.json. The website as it is published serves the
// file of that name: {"dev":false}, and nothing else. Only the dev console
// (src/http/dev-server.ts) answers it itself, with {"dev":true,…}. So a
// published page gets an answer and no red line in the browser's console,
// and the answer switches nothing on: only `dev: true` counts, said out
// loud. No answer, an error, a page of HTML, any other JSON: not dev.
//
// /dev/config is still the dev console's own address (scripts and journeys
// use it) and is still not found on a published server. No page asks it.

export const DEV_TOOLS_PATH = '/dev-tools.json';

/** The answer if it says this is the dev console, else null. */
export function devAnswer(body) {
  return body !== null && typeof body === 'object' && !Array.isArray(body) && body.dev === true ? body : null;
}

const asked = new WeakMap();

/** `{ dev: true, network, emailCode, apiKey }` on the dev console; null everywhere else. One request a page. */
export function devConfig(win = globalThis) {
  let answer = asked.get(win);
  if (!answer) {
    answer = (async () => {
      try {
        const res = await win.fetch(DEV_TOOLS_PATH, { credentials: 'same-origin' });
        // Read to the end either way: a body left unread keeps the request open, and a page that never goes quiet.
        const text = await res.text();
        return res.ok ? devAnswer(JSON.parse(text)) : null;
      } catch {
        return null;
      }
    })();
    asked.set(win, answer);
  }
  return answer;
}
