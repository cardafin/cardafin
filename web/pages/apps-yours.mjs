// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /apps/yours — your own websites with the button "Sign in with Cardafin";
// /apps/yours/<domain> — one of them, as boxes: its keys, the code for its
// server, the button, then what a website can do once it works: return
// addresses, widgets, API keys and callbacks.
//
// A secret (the website's, an API key, a callback's) is shown once, when it
// is made, and is never kept by this page beyond that moment.

import { shell, mark } from '/shell.mjs';
import { api, messageOf } from '/api.mjs';
import { h, fill, seg, copyButton, busy, confirmBox, toast, ago, dateTime, box, pill, stepper, codeBox, skeleton } from '/kit.mjs';
import { apiSnippet, buttonSnippet, callbackSnippet, domainFrom, nodeSnippet, widgetSnippet } from '/pages/apps-parts.mjs';

const app = await shell('apps', { width: 'task' });
const domain = domainFrom(location.pathname);
const issuer = location.origin;
const post = (path, body) => api(path, { method: 'POST', body });
const HOME = { label: 'Home', href: '/' };
const DEVELOPERS = { label: 'Developers', href: '/apps' };
const root = h('div.view');
app.main.append(root);

/** The secret made on the list page, carried to the setup page once (this tab only). */
const once = {
  put(key, value) { try { sessionStorage.setItem(`cardafin:once:${key}`, value); } catch { /* shown on this page instead */ } },
  take(key) { try { const v = sessionStorage.getItem(`cardafin:once:${key}`); sessionStorage.removeItem(`cardafin:once:${key}`); return v; } catch { return null; } },
};

/** Code to copy: a mono box with its Copy button; long code scrolls inside it. */
const code = (text) => { const el = codeBox(text); el.classList.add('ap-code'); return el; };
/** A secret, at the one moment it can be seen. */
const shownOnce = (label, value, note) => h('div.note.warn.ap-once', { role: 'status' }, h('b', label), h('div.codebox', h('pre', h('code', value)), copyButton(value)), h('span', note));
const about = (...text) => h('div.box-foot.ap-about', text);

// ---- the list ----------------------------------------------------------

async function drawList() {
  document.title = 'Your own websites · cardafin';
  app.crumb(HOME, DEVELOPERS, 'Your own websites');
  const input = h('input.input', { id: 'ap-address', name: 'address', placeholder: 'plotmap.com', autocomplete: 'off', spellcheck: false, autocapitalize: 'none' });
  const go = h('button.btn.primary', { type: 'submit' }, 'Get the keys');
  const err = h('span.ap-err', { role: 'alert' });
  const form = box({ tag: 'form', title: 'Add a website', id: 'add', foot: [err, go] },
    h('div.box-body', h('div.field', h('label', { for: 'ap-address' }, 'Your website’s address'), input,
      h('span.hint', 'Then come the steps: two keys, a few lines for your server, and the button.'))));
  form.noValidate = true;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    go.disabled = true;
    try {
      const made = await post('/v1/apps/yours', { address: input.value });
      once.put(made.domain, made.secret);
      location.assign(`/apps/yours/${made.domain}`);
    } catch (error) {
      err.textContent = error.details?.reason === 'exists' ? 'You already added that website.' : messageOf(error);
      go.disabled = false;
    }
  });

  const sites = box({ title: 'Your websites', id: 'sites' }, h('div.box-body', skeleton(), skeleton()));
  fill(root, sites, form);

  const data = await api('/v1/apps/yours');
  fill(sites,
    h('div.box-head', h('h2', 'Your websites'), h('div.tools', h('span.muted.small', 'With the button “Sign in with Cardafin”'))),
    data.websites.length
      ? h('div.scroll', h('table.ap-table',
        h('thead', h('tr', h('th', 'Website'), h('th', 'Signed in'), h('th.at-end', 'Status'))),
        h('tbody', data.websites.map((w) => h('tr.click', { onclick: (e) => { if (!e.target.closest('a')) location.assign(`/apps/yours/${w.domain}`); } },
          h('td', h('span.asset', h('span.avatar', { 'aria-hidden': 'true' }, w.domain.charAt(0).toUpperCase()), h('a', { href: `/apps/yours/${w.domain}` }, h('b', w.domain)))),
          h('td', w.people > 0 ? `${w.people} ${w.people === 1 ? 'person' : 'people'}` : h('span.muted', 'Nobody yet')),
          h('td.at-end', w.finished ? pill('Working', 'good') : pill('Not finished', 'warn')))))))
      : h('div.empty', h('h3', 'None yet'), h('p', 'Put “Sign in with Cardafin” on a website of yours: add its address below.')));
}

// ---- one website -------------------------------------------------------

async function drawSite() {
  document.title = `${domain} · cardafin`;
  app.crumb(HOME, DEVELOPERS, { label: 'Your own websites', href: '/apps/yours' }, domain);
  const body = root;

  let site;
  try {
    site = await api(`/v1/apps/yours/site?domain=${encodeURIComponent(domain)}`);
  } catch {
    fill(body, h('section.box', h('div.empty', h('h3', 'No such website'), h('p', `You have no website with the address ${domain}.`), h('div.row', h('a.btn', { href: '/apps/yours' }, 'Your own websites')))));
    return;
  }
  let fresh = once.take(domain);

  // -- step 2: the keys --
  const keysLine = h('div');
  function drawKeys() {
    const again = h('button.linkbtn', { type: 'button' }, 'Make a new one');
    again.addEventListener('click', async () => {
      const yes = await confirmBox({ title: 'Make a new secret?', text: `The old secret stops working at once: ${domain} cannot sign anyone in until you put the new one on its server.`, yes: 'Make a new one' });
      if (!yes) return;
      await busy(again, async () => {
        const made = await post('/v1/apps/yours/secret', { domain });
        fresh = made.secret;
        site.secretHint = made.secretHint;
        drawKeys();
      });
    });
    fill(keysLine,
      h('dl.pairs.ap-keys',
        h('div', h('dt', 'Website'), h('dd', domain)),
        h('div', h('dt', 'Client ID'), h('dd', h('code', site.id), copyButton(site.id))),
        h('div', h('dt', 'Client secret'), h('dd', h('code', `cfk_…${site.secretHint}`), again))),
      fresh ? h('div.box-body', shownOnce('The secret, shown this once', fresh, 'Copy it to your server now, as CARDAFIN_SECRET. cardafin keeps no copy it can show you again.')) : null);
  }
  drawKeys();

  // -- step 3: the lines --
  const redirectUri = site.redirectUris[0];
  const lines = h('div');
  const drawLines = (tab) => fill(lines, tab === 'node'
    ? h('div.box-body',
      h('p.small.muted', 'With the library ', h('code', 'openid-client'), '. Put the two keys in CARDAFIN_ID and CARDAFIN_SECRET. “session” is what your website keeps about one visitor. Know people by id: a username can change.'),
      code(nodeSnippet({ issuer, redirectUri })))
    : [
      h('dl.pairs.ap-facts',
        h('div', h('dt', 'Issuer'), h('dd', issuer)),
        h('div', h('dt', 'Discovery'), h('dd', `${issuer}/.well-known/openid-configuration`)),
        h('div', h('dt', 'Client ID'), h('dd', site.id)),
        h('div', h('dt', 'Client secret'), h('dd', `cfk_…${site.secretHint}`)),
        h('div', h('dt', 'Return address'), h('dd', redirectUri)),
        h('div', h('dt', 'Scopes'), h('dd', 'openid profile email wallet')),
        h('div', h('dt', 'Flow'), h('dd.ap-plain', 'Authorization code, PKCE S256')),
        h('div', h('dt', 'Signed with'), h('dd', 'RS256'))),
      about(h('span', 'Any library for OpenID Connect works. ', h('code', 'sub'), ' is the person’s cardafin id and never changes. ', h('code', 'email'), ' and ', h('code', 'wallet'), ' are passed on only if you ask and the person says yes. Add ', h('code', 'prove=wallet'), ' to have their wallet sign as they come.')),
    ]);
  const tabs = seg([{ value: 'node', label: 'Node.js' }, { value: 'other', label: 'Another library' }], 'node', drawLines, { label: 'Your server' });
  drawLines('node');

  // -- after the steps --
  const returns = h('textarea.input.ap-uris', { id: 'ap-returns', rows: Math.max(2, site.redirectUris.length), spellcheck: false, 'aria-label': 'Return addresses, one a line' });
  returns.value = site.redirectUris.join('\n');
  const returnsErr = h('span.ap-err', { role: 'alert' });
  const saveReturns = h('button.btn', { type: 'button' }, 'Save');
  saveReturns.addEventListener('click', async () => {
    returnsErr.textContent = '';
    saveReturns.disabled = true;
    try {
      const saved = await post('/v1/apps/yours/redirects', { domain, redirectUris: returns.value.split('\n').map((s) => s.trim()).filter(Boolean) });
      returns.value = saved.redirectUris.join('\n');
      toast('Saved');
    } catch (error) {
      returnsErr.textContent = messageOf(error);
    }
    saveReturns.disabled = false;
  });

  // API keys
  const keyList = h('div.scroll');
  const keyOnce = h('div');
  const keyName = h('input.input', { placeholder: 'A name for the key, like Server', 'aria-label': 'A name for the key', maxLength: 40 });
  const keyErr = h('span.ap-err', { role: 'alert' });
  const keyForm = h('form.ap-form', { novalidate: true }, keyName, h('button.btn', { type: 'submit' }, 'Make a key'), keyErr);
  function drawApiKeys() {
    fill(keyList, h('table.ap-table',
      h('thead', h('tr', h('th', 'Name'), h('th', 'Key'), h('th', 'Last used'), h('th.at-end', h('span.sr-only', 'Revoke')))),
      h('tbody', site.keys.map((k) => {
        const revoke = h('button.btn.sm.danger', { type: 'button', 'aria-label': `Revoke ${k.name}` }, 'Revoke');
        revoke.addEventListener('click', async () => {
          if (!(await confirmBox({ title: `Revoke “${k.name}”?`, text: 'Anything using this key stops working at once.', yes: 'Revoke', danger: true }))) return;
          await busy(revoke, async () => {
            await post('/v1/apps/yours/keys/revoke', { domain, id: k.id });
            site.keys = site.keys.filter((x) => x.id !== k.id);
            drawApiKeys();
          });
        });
        return h('tr', h('td', h('b', k.name)), h('td', h('code', `cfa_…${k.hint}`)), h('td.ap-when', k.lastUsedAt ? ago(k.lastUsedAt) : 'Not used yet'), h('td.at-end', revoke));
      }))));
    keyList.hidden = site.keys.length === 0;
  }
  keyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    keyErr.textContent = '';
    try {
      const made = await post('/v1/apps/yours/keys', { domain, name: keyName.value });
      site.keys.push({ id: made.id, name: made.name, hint: made.hint, createdAt: Date.now(), lastUsedAt: null });
      keyName.value = '';
      drawApiKeys();
      fill(keyOnce, shownOnce(`The key “${made.name}”, shown this once`, made.key, 'Copy it to your server now, as CARDAFIN_API_KEY. If it is lost, revoke it and make another.'));
    } catch (error) {
      keyErr.textContent = messageOf(error);
    }
  });
  drawApiKeys();

  // Callbacks
  const hookUrl = h('input.input', { placeholder: `${site.origin}/hooks/cardafin`, 'aria-label': 'Callback address', spellcheck: false, value: site.callback?.url ?? '' });
  const hookErr = h('span.ap-err', { role: 'alert' });
  const hookOnce = h('div');
  const hookState = h('p.muted.ap-state');
  const test = h('button.btn', { type: 'button' }, 'Send a test event');
  const newHookSecret = h('button.linkbtn', { type: 'button' }, 'Make a new signing secret');
  const log = h('div.scroll');
  const saveHook = async (extra = {}) => {
    hookErr.textContent = '';
    try {
      const saved = await post('/v1/apps/yours/callback', { domain, url: hookUrl.value.trim() || null, ...extra });
      site.callback = saved.url ? { url: saved.url, secretHint: saved.secret ? saved.secret.slice(-4) : site.callback?.secretHint } : null;
      fill(hookOnce, saved.secret ? shownOnce('The signing secret, shown this once', saved.secret, 'Copy it to your server now, as CARDAFIN_CALLBACK_SECRET. Every callback is signed with it.') : null);
      drawHook();
      toast(saved.url ? 'Saved' : 'Callbacks are off');
    } catch (error) {
      hookErr.textContent = messageOf(error);
    }
  };
  const hookForm = h('form.ap-form', { novalidate: true }, hookUrl, h('button.btn', { type: 'submit' }, 'Save'), test, hookErr);
  hookForm.addEventListener('submit', (e) => { e.preventDefault(); saveHook(); });
  newHookSecret.addEventListener('click', async () => {
    if (await confirmBox({ title: 'Make a new signing secret?', text: 'Callbacks are signed with the new one from now on. Put it on your server, or it will refuse them.', yes: 'Make a new one' })) await saveHook({ newSecret: true });
  });
  test.addEventListener('click', () => busy(test, async () => {
    const d = await post('/v1/apps/yours/callback/test', { domain });
    toast(d.status === 'delivered' ? `Delivered: your server answered ${d.responseStatus}` : `Not delivered: ${d.error}`, { bad: d.status !== 'delivered' });
    await drawLog();
  }));
  function drawHook() {
    test.disabled = !site.callback;
    fill(hookState, site.callback
      ? ['Signed with the secret ', h('code', `cfh_…${site.callback.secretHint}`), '. ', newHookSecret]
      : 'Off. Type an address on your website and save.');
  }
  const STATUS = { delivered: ['good', 'Delivered'], waiting: ['warn', 'Will try again'], failed: ['bad', 'Given up'] };
  async function drawLog() {
    const { deliveries } = await api(`/v1/apps/yours/deliveries?domain=${encodeURIComponent(domain)}`).catch(() => ({ deliveries: [] }));
    fill(log, deliveries.length === 0 ? h('div.none', 'Nothing sent yet.') : h('table',
      h('thead', h('tr', h('th', 'Event'), h('th', 'Result'), h('th', 'Your server said'), h('th.at-end', 'Tries'), h('th.at-end', 'When'))),
      h('tbody', deliveries.map((d) => h('tr',
        h('td', h('code', d.event)),
        h('td', pill(STATUS[d.status][1], STATUS[d.status][0])),
        h('td', d.responseStatus ? String(d.responseStatus) : (d.error ?? '')),
        h('td.num', String(d.attempts)),
        h('td.num', { title: dateTime(d.createdAt) }, ago(d.createdAt)))))));
  }
  drawHook();

  const remove = h('button.btn.danger', { type: 'button' }, 'Remove');
  remove.addEventListener('click', async () => {
    if (!(await confirmBox({ title: `Remove ${domain}?`, text: 'Its keys stop working, and everyone who signed in there with cardafin is signed out of it. This cannot be undone.', yes: 'Remove', danger: true }))) return;
    await busy(remove, async () => {
      await post('/v1/apps/yours/remove', { domain });
      location.assign('/apps/yours');
    });
  });

  const username = app.profile?.username;
  const sec = (...content) => h('div.box-body', content);
  const say = (...text) => h('p.small.muted', text);

  fill(body,
    stepper(['Address', 'Keys', 'Server code', 'Button'], site.finished ? 4 : 2, { label: 'Setting it up' }),

    box({ title: 'Keys', id: 'keys', tools: site.finished ? pill('Working', 'good') : pill('Not finished', 'warn') },
      keysLine,
      about(`People see ${domain} when they sign in, and no name you choose: anybody could choose any name.`)),

    box({ title: 'Server code', id: 'server', tools: tabs }, lines),

    box({ title: 'The button', id: 'button' },
      sec(h('div', h('span.with-cardafin', mark(), 'Sign in with Cardafin')), code(buttonSnippet())),
      about(h('span.status', site.finished
        ? [h('i.dot'), `It works: ${site.people} ${site.people === 1 ? 'person has' : 'people have'} signed in.`]
        : [h('i.dot.warn'), 'Nobody has signed in yet. Press the button on your website to finish.']))),

    box({ title: 'Return addresses', id: 'returns', foot: [returnsErr, saveReturns] },
      sec(h('div.field', h('label', { for: 'ap-returns' }, 'Where people come back to'), returns,
        h('span.hint', `After saying yes, a person is sent back to one of these, and nowhere else. One a line, on ${domain}.`)))),

    box({ title: 'Widgets', id: 'widgets' },
      sec(say('One script, then a tag wherever you want the thing. cardafin draws it in a frame of its own, and your page hears what happened as events.'),
        code(widgetSnippet({ issuer, clientId: site.id, username, redirectUri })))),

    box({ title: 'API keys', id: 'api-keys' },
      keyList,
      sec(keyOnce, keyForm,
        say('A key lets your server ask cardafin things: look up a @username, ask for a payment and see whether it was paid, list your payments. Keep it on your server, never in a page.'),
        code(apiSnippet({ issuer })))),

    box({ title: 'Callbacks', id: 'callbacks' },
      sec(say('cardafin tells your server when something happens: ', h('code', 'signin'), ', ', h('code', 'payment.received'), ', ', h('code', 'payment.confirmed'), '. Each is a signed POST; if your server does not answer, it is tried again for a few hours.'),
        hookForm, hookState, hookOnce),
      h('div.day', 'Sent lately'), log,
      h('div.day', 'Check the signature'), sec(code(callbackSnippet()))),

    box({ title: 'Remove this website', id: 'remove' },
      h('div.box-body.ap-remove', h('span.muted.small', 'Its keys stop working, and everyone who signed in there with cardafin is signed out of it.'), remove)));

  await drawLog();
}

await (domain ? drawSite() : drawList());
