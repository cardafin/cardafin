// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The site as it is now, as a person with a real wallet extension: the part
// real-lace.mjs and real-eternl.mjs share. Each of them starts the site and
// the browser, sets its wallet up, and hands this an `adapter` that knows the
// wallet's own windows; everything about the site's pages lives here, once,
// so that the two real wallets are walked through exactly the same site.
//
// Every check is said and kept; one that fails does not stop the walk. What
// a wallet did that nobody decided beforehand (how long a refusal takes, what
// its window says) is recorded in `J`, not judged.
//
// The walk, on one origin the wallet has never let in:
//   A  the wallet list; a declined connection and the next try; its connect
//      window left unanswered; the wrong network (the page is told the site
//      runs on Mainnet: the wallet is never moved); a declined signature
//   B  sign up starting with an email, the wallet second; Home; "Stop
//      payments to this wallet" with a single wallet, and Pause; a second
//      wallet added and removed; the real wallet removed
//   C  sign up starting with the wallet; Home; paid by @name, on Home and in
//      Activity; Receive and what it says about privacy; Send; a payment
//      request; the wallet offered to another profile; out and in again; a
//      new sign-in ending the one before; what the site reads from the wallet
//
// Only test wallets: the wallet under test holds a throwaway phrase with no
// funds on any real network, and the money is the dev console's.

import { STRANGER } from '../../extension/test/txs.mjs';
import { createPayer } from './payer.mjs';

const CODE = '111111';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const flat = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/**
 * @param {{
 *   context: import('playwright').BrowserContext,
 *   base: () => string,                       the site's origin now (it changes hands if the server is started again)
 *   label: string, key: string,               'Lace', 'lace'
 *   expected: { rewardAddress: string, rewardAddressHex: string, paymentAddress: string, paymentAddressHex: string },
 *   adapter: {
 *     classify: (url: string) => 'connect' | 'signData' | 'signTx' | null,
 *     answer: (popup: import('playwright').Page, kind: string, how: 'approve' | 'decline') => Promise<object>,
 *     sharesAccountKey: boolean,              does a site get the account key (CIP-104)?
 *     signsOnDevNetwork: boolean,             can it sign a payment of the dev console's coins?
 *     unansweredWaitMs: number,               how long to leave its connect window unanswered
 *     afterFirstDecline?: (tools: object) => Promise<object>,
 *   },
 *   check: (what: string, ok: boolean, detail?: string) => void,
 *   log: (...a: unknown[]) => void,
 *   shot: (page: import('playwright').Page, name: string) => Promise<void>,
 *   save: (journey: object) => void,
 *   restartServer: () => Promise<void>,       a new, empty site on the same origin
 * }} env
 */
export async function realJourney({ context, base, label, key, expected, adapter, check, log, shot, save, restartServer }) {
  const tag = Date.now().toString(36).slice(-5);
  const J = { wallet: label, at: new Date().toISOString(), origin: base() };
  const keep = () => save(J);

  // --- the wallet's windows -------------------------------------------------------------------
  const pops = [];
  const onPage = (p) => pops.push({ p, at: Date.now(), handled: false, kind: null });
  context.on('page', onPage);
  const kindOf = (w) => (w.kind ??= adapter.classify(w.p.url()));
  const windowsSince = (t) => pops.filter((w) => w.at >= t && kindOf(w)).map((w) => w.kind);
  const closeWindows = async (t) => { for (const w of pops) if (w.at >= t && kindOf(w) && !w.p.isClosed()) await w.p.close().catch(() => {}); };

  /**
   * Do `trigger` (a click on the site), answer each wallet window that opens the way `policy` says
   * ({ connect, signData, signTx }: 'approve' | 'decline' | 'leave'; approve when not said), and stop
   * when `until()` is true. Returns what opened, in order.
   */
  async function drive(trigger, { policy = {}, until, timeout = 120_000 } = {}) {
    const t0 = Date.now();
    const trail = [];
    await trigger();
    for (;;) {
      const w = pops.find((x) => x.at >= t0 - 50 && !x.handled && kindOf(x));
      if (w) {
        w.handled = true;
        const how = policy[w.kind] ?? 'approve';
        const entry = { kind: w.kind, how, afterMs: w.at - t0 };
        trail.push(entry);
        if (how !== 'leave') {
          try {
            entry.seen = await adapter.answer(w.p, w.kind, how);
          } catch (error) {
            entry.driverError = String(error?.message ?? error).split('\n')[0];
          }
        }
        continue;
      }
      if (until && await until().catch(() => false)) break;
      if (Date.now() - t0 > timeout) { trail.push({ kind: 'nothing more happened', afterMs: Date.now() - t0 }); break; }
      await sleep(250);
    }
    return trail;
  }
  const kinds = (trail) => trail.map((t) => t.kind);

  // --- the site's page, and what goes wrong on it ------------------------------------------------
  const problems = [];
  const violations = [];
  await context.exposeBinding('__cardafinCspSeen', ({ page: from }, v) => { violations.push({ page: from?.url() ?? '', ...v }); }).catch(() => {});
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      try { window.__cardafinCspSeen({ directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber, sample: e.sample }); } catch { /* not a page of ours */ }
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (e) => problems.push(`pageerror at ${new URL(page.url()).pathname}: ${e.message}`));
  /** What the wallet's own script wrote to the page's console as errors (Eternl logs every refusal there): kept, not ours. */
  const walletLines = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/^chrome-extension:/.test(m.location()?.url ?? '')) { walletLines.push(text.slice(0, 200)); return; }
    // A refused request is shown by the browser as an error line; the checks themselves look at what the page then says.
    if (/favicon|Failed to load resource/.test(text)) return;
    problems.push(`console at ${new URL(page.url()).pathname}: ${text.slice(0, 300)}`);
  });

  const go = (urlPath) => page.goto(`${base()}${urlPath}`, { waitUntil: 'networkidle' });
  const call = (urlPath, body) => page.evaluate(async ([p, b]) => {
    const res = await fetch(p, b === null ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    return { status: res.status, body: await res.json().catch(() => null) };
  }, [urlPath, body ?? null]);
  const me = async () => (await call('/v1/profiles/me')).body;
  const walletsNow = async () => (await call('/v1/accounts/wallets')).body?.wallets ?? [];
  const chainAccount = async (stake) => (await fetch(`${base()}/testnet/api/account?stake=${encodeURIComponent(stake)}`)).json();
  const pickIn = (scope) => scope.locator('button.wallet-pick', { hasText: new RegExp(label, 'i') }).first();
  const errorIn = (scope) => scope.locator('.wallet-error').first();
  const saidIn = async (scope) => flat(await errorIn(scope).innerText().catch(() => ''));
  const said = (scope) => async () => (await saidIn(scope)) !== '';
  const heading = (name) => page.getByRole('heading', { name });
  const sessionCookie = async () => (await context.cookies(base())).find((c) => /cardafin_session$/.test(c.name));

  /** One part of the walk. What it throws is a failed check, and the walk goes on. */
  async function part(name, fn) {
    log(`\n-- ${name}`);
    try {
      await fn();
    } catch (error) {
      check(`${name}: the driver got through it`, false, String(error?.message ?? error).split('\n').slice(0, 3).join(' | '));
      await shot(page, `failed-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`);
    }
    keep();
  }

  /** Somebody else on cardafin (a test wallet on the Dev network). Made again if the site was started again. */
  let payerOnce = null;
  const payer = () => (payerOnce ??= createPayer(base(), { walletId: 'heidi', email: `payer-${tag}@example.com`, username: `payer_${tag}` }));

  /** The test wallet built into the dev console: it asks in the page itself (connect, then the message). */
  async function devWallet(scope, person, done) {
    await scope.locator('.wallet-dev select').selectOption({ label: person });
    let finished = false;
    const waiting = done().then(() => { finished = true; }, () => { finished = true; });
    await scope.locator('button.wallet-pick', { hasText: 'Cardafin Web Wallet' }).click();
    const approve = page.getByRole('button', { name: 'Approve', exact: true });
    for (let i = 0; i < 80 && !finished; i += 1) {
      if (await approve.isVisible().catch(() => false)) await approve.click().catch(() => {});
      await sleep(300);
    }
    await waiting;
  }

  const emailCode = async (email) => {
    await go('/signin');
    await page.locator('#email').fill(email);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.locator('#code').fill(CODE);
  };
  const takeUsername = async (username) => {
    await heading('One last thing').waitFor();
    await page.locator('#username').fill(username);
    await page.getByText(`@${username} is free.`).waitFor();
    await page.getByRole('button', { name: 'Take this username' }).click();
    await page.waitForURL(`${base()}/`);
    await page.waitForLoadState('networkidle');
  };
  /** What Home says about the wallets on the profile, and the total. */
  const homeSays = async () => {
    await go('/');
    await page.locator('#wallets .home-wallet').first().waitFor();
    return {
      wallets: (await page.locator('#wallets .home-wallet').evaluateAll((rows) => rows.map((r) => ({ name: r.querySelector('b')?.textContent ?? '', under: r.querySelector('.muted')?.textContent ?? '', money: r.querySelector('.num')?.textContent ?? '' })))),
      total: flat(await page.locator('#total').innerText()),
      lately: flat(await page.locator('#lately').innerText().catch(() => '')).slice(0, 400),
    };
  };
  const profileRow = (name) => page.locator('#wallets .m-row').filter({ has: page.locator('.m-text > b', { hasText: name }) }).first();
  const stopWindow = (name) => page.getByRole('dialog', { name: `Stop payments to ${name}?` });

  // ================================================================================================
  // A. Before anybody is signed in
  // ================================================================================================

  await part('A1 listed', async () => {
    await go('/signin');
    await pickIn(page).waitFor();
    const listed = await page.evaluate(() => [...document.querySelectorAll('button.wallet-pick')].map((b) => ({ name: b.querySelector('b')?.textContent, img: b.querySelector('img.wallet-icon')?.getAttribute('src') ?? null, verb: b.querySelector('.go')?.textContent })));
    const own = await page.evaluate((k) => ({ icon: window.cardano[k].icon, name: window.cardano[k].name, apiVersion: window.cardano[k].apiVersion, supportedExtensions: window.cardano[k].supportedExtensions ?? null, keys: Object.keys(window.cardano) }), key);
    const row = listed.find((l) => new RegExp(`^${label}$`, 'i').test(l.name ?? ''));
    J.listed = { rows: listed.map((l) => ({ name: l.name, verb: l.verb, icon: l.img ? `${l.img.slice(0, 32)}… (${l.img.length} chars)` : null })), provider: { name: own.name, apiVersion: own.apiVersion, supportedExtensions: own.supportedExtensions, windowCardanoKeys: own.keys }, iconIsTheWalletsOwn: row?.img === own.icon };
    await shot(page, 'a1-signin');
    check(`A1. the sign-in page lists ${label} by its own name, with the picture ${label} itself gives`, row?.name === label && row.img === own.icon, JSON.stringify(J.listed.rows));
    J.newOrigin = await page.evaluate((k) => window.cardano[k].isEnabled(), key);
  });

  await part('A2 declined connection', async () => {
    let t0 = Date.now();
    let trail = await drive(() => pickIn(page).click(), { policy: { connect: 'decline' }, until: said(page), timeout: 60_000 });
    J.declined = { first: { windows: kinds(trail), message: await saidIn(page), tookMs: Date.now() - t0 } };
    check('A2. a declined connection is said plainly', kinds(trail)[0] === 'connect' && J.declined.first.message === 'Connection was declined, so nothing was shared.', JSON.stringify(J.declined.first));
    if (kinds(trail)[0] !== 'connect') check(`A2. this origin was new to ${label}`, false, `no connect window opened: ${label} has let ${base()} in before, so the declined-connection steps did not run as written`);

    if (adapter.afterFirstDecline) J.declined.raw = await adapter.afterFirstDecline({ page, windowsSince, drive, kinds, check });

    // Chosen again straight away, as a person who pressed the wrong button does.
    t0 = Date.now();
    trail = await drive(() => pickIn(page).click(), { policy: { connect: 'decline' }, until: said(page), timeout: 60_000 });
    J.declined.again = { windows: kinds(trail), windowAfterMs: trail[0]?.afterMs ?? null, message: await saidIn(page), reloadButton: await page.getByRole('button', { name: 'Reload and try again' }).count() };
    await shot(page, 'a2-declined-again');
    check(`A2. chosen again at once: ${label} opens its window again, and a second no is a plain decline (no "Reload" needed)`, kinds(trail)[0] === 'connect' && J.declined.again.message === 'Connection was declined, so nothing was shared.' && J.declined.again.reloadButton === 0, JSON.stringify(J.declined.again));
  });

  await part('A3 unanswered connect window', async () => {
    await sleep(2500); // past the moment a wallet refuses without asking after a no
    const t0 = Date.now();
    const trail = await drive(() => pickIn(page).click(), { policy: { connect: 'leave' }, until: said(page), timeout: adapter.unansweredWaitMs });
    const window_ = pops.find((w) => w.at >= t0 && kindOf(w) === 'connect');
    J.unanswered = { windows: kinds(trail), message: await saidIn(page), afterMs: Date.now() - t0, windowStillOpen: window_ ? !window_.p.isClosed() : null, buttonsBusyMeanwhile: await pickIn(page).isDisabled() };
    await shot(page, 'a3-unanswered');
    await closeWindows(t0);
    // What the page says once the window is gone (closed by the person without an answer).
    await errorIn(page).filter({ hasText: /\S/ }).waitFor({ timeout: 20_000 }).catch(() => {});
    J.unanswered.afterClosingTheWindow = { message: await saidIn(page), buttonsUsable: await pickIn(page).isEnabled(), afterMs: Date.now() - t0 };
    await shot(page, 'a3-unanswered-closed');
    const gaveUp = `${label} waited for an answer in its window and gave up, so it is not connected. Choose it again, and answer in its window.`;
    const ok = J.unanswered.message === gaveUp || (J.unanswered.message === '' && J.unanswered.afterClosingTheWindow.message !== '' && J.unanswered.afterClosingTheWindow.buttonsUsable);
    check(`A3. ${label}'s connect window left unanswered: the page is not left hanging`, ok, JSON.stringify(J.unanswered));
  });

  await part('A4 wrong network', async () => {
    await sleep(2500);
    // The wallet is NOT moved to Mainnet. The page is told the site runs on Mainnet (its /v1/health answer
    // is rewritten for this page) and the wallet stays on its testnet: the same check, from the other side.
    await page.route('**/v1/health', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), network: 'Mainnet' } });
    });
    let trail;
    try {
      trail = await drive(() => pickIn(page).click(), { policy: { signData: 'decline', signTx: 'decline' }, until: said(page), timeout: 90_000 });
    } finally {
      await page.unroute('**/v1/health');
    }
    J.wrongNetwork = { how: `the page was told the site runs on Mainnet; ${label} stayed on its testnet`, message: await saidIn(page), windows: kinds(trail) };
    await shot(page, 'a4-wrong-network');
    check('A4. the wrong network is said before anything is signed', /^This wallet is on a testnet, and cardafin here runs on Mainnet\. Switch the wallet's network and try again\./.test(J.wrongNetwork.message) && !kinds(trail).some((k) => /sign/.test(k)), JSON.stringify(J.wrongNetwork));
    J.network = await page.evaluate(async (k) => {
      const api = await window.cardano[k].enable();
      return { networkId: await api.getNetworkId(), change: await api.getChangeAddress(), reward: await api.getRewardAddresses() };
    }, key).catch((e) => ({ error: String(e?.info ?? e?.message ?? e) }));
    check(`${label} is on a test network, on the test account`, J.network.networkId === 0 && J.network.reward?.[0] === expected.rewardAddressHex, JSON.stringify(J.network));
  });
  if (J.network?.networkId !== 0) {
    check('the walk went on', false, `${label} is not on a test network (or did not connect): stopped here, nothing was signed`);
    context.off('page', onPage);
    keep();
    return J;
  }

  await part('A5 declined signature', async () => {
    const trail = await drive(() => pickIn(page).click(), { policy: { signData: 'decline' }, until: said(page), timeout: 90_000 });
    J.declinedSignature = { windows: kinds(trail), message: await saidIn(page), signedIn: (await call('/v1/profiles/me')).status === 200, windowText: flat(trail.find((t) => t.kind === 'signData')?.seen?.text).slice(0, 500) };
    J.declinedSignature.windowNamesThisSite = J.declinedSignature.windowText.includes(`${new URL(base()).host} wants you to`);
    check('A5. a declined signature is said plainly, and nobody is signed in', kinds(trail).includes('signData') && J.declinedSignature.message === 'You declined in the wallet, so nothing was signed.' && !J.declinedSignature.signedIn, JSON.stringify({ ...J.declinedSignature, windowText: `${J.declinedSignature.windowText.slice(0, 160)}…` }));
  });

  // ================================================================================================
  // B. Sign up with an email first; one wallet, two wallets, none of this one
  // ================================================================================================

  const E = { email: `${key}-e-${tag}@example.com`, username: `${key}_e_${tag}` };
  let emailFirst = false;

  await part('B1 sign up, email first', async () => {
    await emailCode(E.email);
    await heading('Finish your profile').waitFor();
    J.emailFirst = { stepLine: flat(await page.locator('.signin-col .lede').innerText()), progress: await page.locator('.signin-progress li').evaluateAll((items) => items.map((li) => `${li.textContent}:${li.className}`)) };
    await shot(page, 'b1-finish-profile');
    const trail = await drive(() => pickIn(page).click(), { until: async () => (await heading('One last thing').isVisible()) || (await saidIn(page)) !== '', timeout: 120_000 });
    J.emailFirst.windows = kinds(trail);
    J.emailFirst.pageError = await saidIn(page);
    J.emailFirst.linkMessageShown = flat(trail.find((t) => t.kind === 'signData')?.seen?.text).slice(0, 400);
    await takeUsername(E.username);
    const profile = await me();
    const list = await walletsNow();
    const account = list[0]?.stakeAccounts?.find((s) => s.rewardAddress === expected.rewardAddress);
    J.emailFirst.profile = { needs: profile?.needs, username: profile?.username, signedInWith: profile?.session?.signedInWith?.kind, wallets: list.map((w) => ({ name: w.name, label: w.label, accounts: w.stakeAccounts.map((s) => ({ mine: s.rewardAddress === expected.rewardAddress, linked: s.linked, hasAccountKey: s.hasAccountKey, accountIndex: s.accountIndex })) })) };
    emailFirst = profile?.needs === null && profile.username === E.username && list.length === 1 && list[0].name === label && account?.linked === true;
    check(`B1. sign up with an email first, ${label} second, a name third: lands on Home with ${label} on the profile under its own name`, emailFirst && new URL(page.url()).pathname === '/' && Boolean(account.hasAccountKey) === adapter.sharesAccountKey, JSON.stringify(J.emailFirst));
    J.emailFirst.home = await homeSays();
    await shot(page, 'b1-home');
    check(`B1. Home shows ${label}`, J.emailFirst.home.wallets.length === 1 && J.emailFirst.home.wallets[0].name === label, JSON.stringify(J.emailFirst.home));
  });

  if (emailFirst) {
    await part('B2 stop payments with a single wallet, and pause', async () => {
      await go('/profile');
      J.single = { row: flat(await profileRow(label).innerText()) };
      await profileRow(label).getByRole('button', { name: 'Disconnect' }).click();
      const dialog = stopWindow(label);
      await dialog.locator('.stop-says li').first().waitFor();
      J.single.says = await dialog.locator('.stop-says li').allInnerTexts();
      J.single.stopOffered = await dialog.locator('#stop-confirm').count();
      J.single.pauseButton = flat(await dialog.locator('#pause-payments').innerText().catch(() => ''));
      await shot(page, 'b2-stop-single');
      check(`B2. "Stop payments to ${label}?" with a single wallet: it says the wallet stays, offers a pause, and no stop`, J.single.stopOffered === 0 && /is the only wallet that signs you in, so it stays on your profile\./.test(J.single.says.join(' ')) && J.single.pauseButton === `Pause payments to my @${E.username}`, JSON.stringify(J.single));
      const toast = page.locator('.toast').first();
      await dialog.locator('#pause-payments').click();
      await toast.waitFor({ timeout: 15_000 }).catch(() => {});
      J.single.pausedToast = flat(await toast.innerText().catch(() => ''));
      J.single.pausedOnServer = (await call('/v1/accounts/receiving')).body?.paused;
      const person = await payer();
      J.single.paidWhilePaused = await person.pay({ username: E.username }, 5).then((p) => ({ paid: true, ...p }), (e) => ({ paid: false, error: e.message, code: e.code, details: e.details }));
      check('B2. Pause payments: paused (and the page says paused, not stopped), and somebody who pays the name is told so and pays nothing', J.single.pausedOnServer === true && J.single.paidWhilePaused.paid === false && /paused/i.test(J.single.pausedToast) && !/stopped/i.test(J.single.pausedToast), JSON.stringify({ toast: J.single.pausedToast, paidWhilePaused: J.single.paidWhilePaused }));
      await go('/receive');
      await page.locator('#paused-note').waitFor();
      J.single.receiveSays = flat(await page.locator('#paused-note').innerText());
      await shot(page, 'b2-receive-paused');
      await page.locator('#pause').click();
      await page.locator('#paused-note').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
      J.single.pausedAfter = (await call('/v1/accounts/receiving')).body?.paused;
      check('B2. Receive says payments are paused, and takes them up again', /are paused\./.test(J.single.receiveSays) && J.single.pausedAfter === false, JSON.stringify({ receive: J.single.receiveSays, pausedAfter: J.single.pausedAfter }));
    });

    const addJudy = async () => {
      await go('/profile');
      await page.locator('#wallets').getByRole('button', { name: 'Add a wallet' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a wallet' });
      await dialog.locator('button.wallet-pick').first().waitFor();
      await devWallet(dialog, 'Judy', () => page.locator('.toast', { hasText: 'Wallet added' }).waitFor({ timeout: 60_000 }));
      await sleep(1200);
      return walletsNow();
    };

    await part('B3 a second wallet, added and removed', async () => {
      let list = await addJudy();
      const second = list.find((w) => !w.stakeAccounts.some((s) => s.rewardAddress === expected.rewardAddress));
      J.second = { added: list.map((w) => w.name) };
      check('B3. a second wallet added from Profile', list.length === 2 && Boolean(second), JSON.stringify(J.second.added));
      await go('/profile');
      await profileRow(second.name).getByRole('button', { name: 'Disconnect' }).click();
      const dialog = stopWindow(second.name);
      await dialog.locator('.stop-says li').first().waitFor();
      J.second.says = await dialog.locator('.stop-says li').allInnerTexts();
      await shot(page, 'b3-stop-second');
      await dialog.locator('#stop-confirm').click();
      await dialog.waitFor({ state: 'detached', timeout: 15_000 });
      await sleep(1200);
      list = await walletsNow();
      J.second.after = list.map((w) => w.name);
      J.second.signInWalletsAfter = (await call('/v1/sessions/methods')).body?.wallets?.map((w) => w.label);
      check(`B3. the second wallet removed again ("Stop payments to this wallet"): ${label} alone is left, and still receives`, list.length === 1 && list[0].name === label && new RegExp(`(keep going|will go) to ${label}`).test(J.second.says.join(' ')), JSON.stringify(J.second));
    });

    await part('B4 the real wallet removed from the profile', async () => {
      const list = await addJudy();
      if (list.length !== 2) throw new Error(`expected two wallets before removing ${label}, found ${list.map((w) => w.name).join(', ')}`);
      await go('/profile');
      await profileRow(label).getByRole('button', { name: 'Disconnect' }).click();
      const dialog = stopWindow(label);
      await dialog.locator('.stop-says li').first().waitFor();
      J.removed = { says: await dialog.locator('.stop-says li').allInnerTexts() };
      await shot(page, 'b4-stop-real');
      await dialog.locator('#stop-confirm').click();
      await dialog.waitFor({ state: 'detached', timeout: 15_000 });
      await sleep(1200);
      J.removed.walletsAfter = (await walletsNow()).map((w) => w.name);
      J.removed.signInWalletsAfter = (await call('/v1/sessions/methods')).body?.wallets?.map((w) => w.label);
      const person = await payer();
      J.removed.paidAfter = await person.pay({ username: E.username }, 4).then((p) => ({ paid: true, address: p.address, toTheRemovedWallet: p.address === expected.paymentAddress }), (e) => ({ paid: false, error: e.message }));
      check(`B4. "Stop payments to ${label}": it leaves the profile, it no longer signs in to it, and payments to the name go to the other wallet`, !J.removed.walletsAfter.includes(label) && J.removed.walletsAfter.length === 1 && J.removed.paidAfter.paid === true && J.removed.paidAfter.toTheRemovedWallet === false, JSON.stringify(J.removed));
    });
  }

  // ================================================================================================
  // C. Sign up with the wallet first, and live with it
  // ================================================================================================

  const W = { email: `${key}-w-${tag}@example.com`, username: `${key}_w_${tag}` };
  let walletFirst = false;

  await part('C1 sign up, wallet first', async () => {
    const start = async () => {
      await call('/v1/sessions/signout', {}).catch(() => {});
      await go('/signin');
      await pickIn(page).waitFor();
      const trail = await drive(() => pickIn(page).click(), { until: async () => (await heading('Finish your profile').isVisible()) || (await saidIn(page)) !== '' || new URL(page.url()).pathname !== '/signin', timeout: 120_000 });
      await sleep(800);
      const profile = (await call('/v1/profiles/me')).body;
      return { windows: kinds(trail), pageError: await saidIn(page), landed: new URL(page.url()).pathname, needs: profile?.needs ?? null, username: profile?.username ?? null, wallets: profile?.wallets?.length ?? 0, signMessageShown: flat(trail.find((t) => t.kind === 'signData')?.seen?.text).slice(0, 400) };
    };
    let first = await start();
    J.walletFirst = { firstTry: first };
    if (first.needs !== 'email') {
      // The wallet was on the first profile until a moment ago. If it did not start a profile of its own
      // now, that is recorded, and the rest is walked on a new, empty site (same origin; the wallet remembers it).
      J.walletFirst.afterRemoval = `after "Stop payments to ${label}" on the first profile, signing in with ${label} did not start a new profile: ${JSON.stringify(first)}`;
      check(`C1. ${label}, taken off one profile, can start another`, false, J.walletFirst.afterRemoval);
      await restartServer();
      payerOnce = null;
      J.walletFirst.siteStartedAgain = true;
      first = await start();
      J.walletFirst.secondTry = first;
    } else if (emailFirst) {
      check(`C1. ${label}, taken off one profile, can start another`, true, 'signing in with it started a new profile');
    }
    check(`C1. sign up with ${label} first: one signature starts a profile, and the page asks for the email next`, first.needs === 'email' && first.wallets === 1 && first.windows.includes('signData') && first.landed === '/signin', JSON.stringify(first));
    J.walletFirst.stepLine = flat(await page.locator('.signin-col .lede').innerText().catch(() => ''));
    await shot(page, 'c1-finish-profile');
    await page.locator('#new-email').fill(W.email);
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.locator('#new-email-code').fill(CODE);
    await takeUsername(W.username);
    const profile = await me();
    const list = await walletsNow();
    const account = list[0]?.stakeAccounts?.find((s) => s.rewardAddress === expected.rewardAddress);
    J.walletFirst.profile = { needs: profile?.needs, username: profile?.username, signedInWith: profile?.session?.signedInWith?.kind, wallets: list.map((w) => ({ name: w.name, label: w.label, accounts: w.stakeAccounts.map((s) => ({ mine: s.rewardAddress === expected.rewardAddress, linked: s.linked, hasAccountKey: s.hasAccountKey, accountIndex: s.accountIndex, source: s.source })) })) };
    walletFirst = profile?.needs === null && profile.username === W.username && list.length === 1 && list[0].name === label && account?.linked === true;
    check(`C1. then an email and a name: lands on Home, ${label} on the profile under its own name${adapter.sharesAccountKey ? ', with its account key' : ', with no account key'}`, walletFirst && new URL(page.url()).pathname === '/' && Boolean(account.hasAccountKey) === adapter.sharesAccountKey, JSON.stringify(J.walletFirst.profile));
    J.walletFirst.home = await homeSays();
    await shot(page, 'c1-home');
    check(`C1. Home shows ${label}, named once`, J.walletFirst.home.wallets.length === 1 && J.walletFirst.home.wallets[0].name === label && J.walletFirst.home.wallets[0].under !== label, JSON.stringify(J.walletFirst.home));
  });

  if (!walletFirst) {
    check('the walk went on', false, 'no profile was made with the wallet first: the parts that need one (paid by name, Receive, Send, requests) were not walked');
    J.problems = problems;
    J.cspViolations = violations;
    context.off('page', onPage);
    keep();
    return J;
  }

  await part('C2 what the site reads from the wallet', async () => {
    J.reads = await page.evaluate(async (k) => {
      const safe = async (f) => { try { const v = await f(); return v === undefined ? '(undefined)' : v; } catch (e) { return { threw: { code: e?.code, info: e?.info, message: e?.message, isError: e instanceof Error } }; } };
      const { accountKeysOf, keysShared } = await import('/auth.mjs');
      const { addressOfWallet } = await import('/wallet.mjs');
      const wallet = window.cardano[k];
      const plain = await wallet.enable();
      const out = {
        supportedExtensions: wallet.supportedExtensions ?? null,
        plain: {
          getExtensionsIsAFunction: typeof plain.getExtensions === 'function',
          getExtensions: await safe(() => plain.getExtensions()),
          hasCip104: typeof plain.cip104?.getAccountPub === 'function',
          experimental: plain.experimental ? Object.keys(plain.experimental) : null,
          keysShared: await safe(() => keysShared(plain)),
          accountKeysOf: (await safe(() => accountKeysOf(plain))),
        },
        used: await safe(() => plain.getUsedAddresses()),
        unused: await safe(() => plain.getUnusedAddresses()),
        change: await safe(() => plain.getChangeAddress()),
        addressTheSiteTakes: await safe(() => addressOfWallet(plain, 'the wallet')),
        collateral: await safe(() => plain.getCollateral?.()),
      };
      if (Array.isArray(wallet.supportedExtensions) && wallet.supportedExtensions.some((e) => Number(e?.cip) === 104)) {
        const asked = await safe(() => wallet.enable({ extensions: [{ cip: 104 }] }));
        out.with104 = asked?.threw ? asked : {
          getExtensions: await safe(() => asked.getExtensions()),
          hasCip104: typeof asked.cip104?.getAccountPub === 'function',
          keysShared: await safe(() => keysShared(asked)),
          accountKeysOf: await safe(() => accountKeysOf(asked)),
        };
      }
      return out;
    }, key);
    const keysWith = J.reads.with104?.accountKeysOf;
    const got = adapter.sharesAccountKey ? Array.isArray(keysWith) && keysWith.length === 1 && keysWith[0].publicKeyHex === expected.accountPublicKeyHex : Array.isArray(J.reads.plain.accountKeysOf) && J.reads.plain.accountKeysOf.length === 0;
    check(`C2. getExtensions() before the account keys: the site ${adapter.sharesAccountKey ? `still gets ${label}'s one account key` : `takes ${label} as a wallet that shares none`}, and no window opens for it`, got && J.reads.plain.getExtensionsIsAFunction, JSON.stringify(J.reads));
  });

  await part('C3 paid by @name', async () => {
    const person = await payer();
    const before = await chainAccount(expected.rewardAddress);
    const first = await person.pay({ username: W.username }, 60).then((p) => p, (e) => ({ error: e.message, code: e.code, details: e.details }));
    const middle = await chainAccount(expected.rewardAddress);
    const second = await person.pay({ username: W.username }, 15).then((p) => p, (e) => ({ error: e.message, code: e.code, details: e.details }));
    const after = await chainAccount(expected.rewardAddress);
    J.paid = { first, second, chain: { before: before.controlled, afterFirst: middle.controlled, afterSecond: after.controlled }, sameAddressBothTimes: first.address === second.address, firstIsTheWalletsOwnAddress: first.address === expected.paymentAddress };
    const landed = BigInt(after.controlled) - BigInt(before.controlled) === 75_000_000n;
    check(`C3. paid by @name straight after sign-up, twice: both land in ${label}'s account (counted by its stake key on the chain)`, !first.error && !second.error && landed, JSON.stringify(J.paid));
    const home = await homeSays();
    J.paid.home = home;
    await shot(page, 'c3-home-paid');
    check('C3. Home shows the money and the payments', /75/.test(home.total) && /60/.test(home.lately) && /15/.test(home.lately), JSON.stringify(home));
    await go('/activity');
    await page.locator('.hx-item').first().waitFor();
    J.paid.activity = await page.locator('.hx-item').evaluateAll((rows) => rows.map((r) => r.innerText.replace(/\s+/g, ' ').trim()));
    await shot(page, 'c3-activity');
    check('C3. Activity shows both payments, from who paid', J.paid.activity.filter((r) => new RegExp(`payer_${tag}`).test(r) && /60|15/.test(r)).length === 2, JSON.stringify(J.paid.activity));
  });

  await part('C4 Receive, and what it says about privacy', async () => {
    await go('/receive');
    const ask = page.getByRole('button', { name: 'Ask my wallet for an address' });
    await page.locator('#address').or(ask).first().waitFor();
    J.receive = { askedTheWallet: (await ask.count()) === 1 };
    if (J.receive.askedTheWallet) await drive(() => ask.click(), { until: async () => (await page.locator('#address').count()) === 1, timeout: 60_000 });
    await page.locator('#address').waitFor();
    J.receive.address = flat(await page.locator('#address').innerText());
    J.receive.isTheWalletsOwnAddress = J.receive.address === expected.paymentAddress;
    J.receive.lede = flat(await page.locator('.rv-lede').innerText());
    J.receive.note = flat(await page.locator('#privacy-note').innerText());
    J.receive.notePrivate = await page.locator('#privacy-note').getAttribute('data-private');
    J.receive.server = (await call('/v1/accounts/receiving')).body?.receiving;
    await shot(page, 'c4-receive');
    // Money sent to the address on the page is this account's.
    const before = await chainAccount(expected.rewardAddress);
    const funded = await fetch(`${base()}/testnet/api/fund`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base() }, body: JSON.stringify({ address: J.receive.address, ada: 7 }) });
    const after = await chainAccount(expected.rewardAddress);
    J.receive.belongsToTheAccount = funded.status === 200 && BigInt(after.controlled) - BigInt(before.controlled) === 7_000_000n;
    check('C4. Receive shows an address, and test money sent to it is this account\'s', /^addr_test1/.test(J.receive.address) && J.receive.belongsToTheAccount, JSON.stringify({ address: J.receive.address, isTheWalletsOwnAddress: J.receive.isTheWalletsOwnAddress, askedTheWallet: J.receive.askedTheWallet }));
    const fix = 'Connect the Cardafin Web Wallet and allow private receiving to hide it.';
    const want = adapter.sharesAccountKey
      ? `Not private. People who pay you can see this wallet's balance. The wallet has no spare account for private payments. ${fix}`
      : `Not private. People who pay you get the same address every time and can see this wallet's balance. ${fix}`;
    check(`C4. Receive says it is not private, why, and what to do (${adapter.sharesAccountKey ? 'one account key, no spare account' : 'no account key'})`, J.receive.notePrivate === 'false' && J.receive.note.startsWith(want), JSON.stringify({ note: J.receive.note, server: J.receive.server }));
    // Is it true? Both payments by name carry this account's stake key (the chain counted them by it above), so
    // anybody who was paid an address can add up the account. And for a wallet with no account key: the same address.
    const paid = J.paid ?? {};
    const stakeVisible = Boolean(paid.chain) && BigInt(paid.chain.afterSecond) - BigInt(paid.chain.before) === 75_000_000n;
    const truth = adapter.sharesAccountKey ? stakeVisible : stakeVisible && paid.sameAddressBothTimes === true && paid.firstIsTheWalletsOwnAddress === true;
    J.receive.statementIsTrue = { stakeKeyOnEveryAddressPaid: stakeVisible, sameAddressBothTimes: paid.sameAddressBothTimes ?? null, thatAddressIsTheWalletsOwn: paid.firstIsTheWalletsOwnAddress ?? null };
    check('C4. and that is true of the two payments made by name', truth, JSON.stringify(J.receive.statementIsTrue));
    check('C4. the words above the address do not promise a new address for every payment', !/new address/i.test(J.receive.lede), J.receive.lede);
  });

  /** On /send: fill in (or take what a request filled in), and go to the check step. */
  async function toReview({ ada } = {}) {
    if (ada !== undefined) {
      await go('/send');
      await page.locator('#to').fill(STRANGER);
      await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
      await page.locator('.sr-amount').fill(String(ada));
    }
    const summary = flat(await page.locator('.sr-sum').innerText().catch(() => ''));
    await page.locator('#review').click();
    await page.locator('#review-step').or(page.locator('#form-error').filter({ hasText: /\S/ })).first().waitFor({ timeout: 30_000 });
    if (!(await page.locator('#review-step').count())) return { failed: flat(await page.locator('#form-error').innerText()), summary };
    await page.locator('#sign-status').filter({ hasText: /\S/ }).waitFor({ timeout: 15_000 }).catch(() => {});
    return { summary, status: flat(await page.locator('#sign-status').innerText()), youPay: flat(await page.locator('#you-pay').innerText().catch(() => '')), button: flat(await page.locator('#sign').innerText()) };
  }
  const signOutcome = async () => (await page.locator('#done').count()) === 1 || flat(await page.locator('#sign-error').innerText().catch(() => '')) !== '';
  const cannotFind = `${label} did not sign, so nothing was sent. It could not find the coins this spends: it looks them up on its own servers. If they only just arrived, wait a minute and sign again. On a test network that only cardafin runs, ${label} cannot sign.`;

  await part('C5 Send', async () => {
    J.send = { review: await toReview({ ada: 12.5 }) };
    await shot(page, 'c5-send-review');
    if (J.send.review.failed) { check('C5. Send reaches the check step', false, J.send.review.failed); return; }
    check('C5. Send: the form, its Summary box, then the check step that names the wallet that signs', /Summary/.test(J.send.review.summary) && new RegExp(`${label}.*signs this\\. Nothing leaves until it does\\.`).test(J.send.review.status), JSON.stringify(J.send.review));
    const held = await chainAccount(expected.rewardAddress);
    if (adapter.signsOnDevNetwork) {
      let trail = await drive(() => page.locator('#sign').click(), { policy: { signTx: 'decline' }, until: signOutcome, timeout: 90_000 });
      J.send.declined = { windows: kinds(trail), message: flat(await page.locator('#sign-error').innerText()) };
      check(`C5. saying no in ${label}'s signing window sends nothing, and says so`, kinds(trail).includes('signTx') && J.send.declined.message === 'You said no in the wallet, so nothing was sent.' && (await chainAccount(expected.rewardAddress)).controlled === held.controlled, JSON.stringify(J.send.declined));
      trail = await drive(() => page.locator('#sign').click(), { until: signOutcome, timeout: 120_000 });
      const done = (await page.locator('#done').count()) === 1;
      const left = await chainAccount(expected.rewardAddress);
      J.send.sent = { windows: kinds(trail), done, windowText: flat(trail.find((t) => t.kind === 'signTx')?.seen?.text).slice(0, 500), receipt: done ? flat(await page.locator('#done').innerText()).slice(0, 300) : null, lead: done ? flat(await page.locator('#done-lead').innerText().catch(() => '')) : null, error: done ? '' : flat(await page.locator('#sign-error').innerText()), leftTheAccount: (BigInt(held.controlled) - BigInt(left.controlled)).toString() };
      await shot(page, 'c5-send-done');
      const spent = BigInt(J.send.sent.leftTheAccount);
      check(`C5. Send with ${label}: its signing window opens, approved there, and the Dev network takes the payment`, kinds(trail).includes('signTx') && done && spent > 12_500_000n && spent < 13_500_000n, JSON.stringify(J.send.sent));
      // After a reload the wallet may say "not enabled" until asked again: Send must still know who signs.
      await page.reload({ waitUntil: 'networkidle' });
      J.send.reload = { isEnabled: await page.evaluate((k) => window.cardano[k].isEnabled(), key) };
      const t0 = Date.now();
      J.send.reload.review = await toReview({ ada: 3 });
      J.send.reload.windowsBeforeSigning = windowsSince(t0);
      trail = await drive(() => page.locator('#sign').click(), { until: signOutcome, timeout: 120_000 });
      J.send.reload.done = (await page.locator('#done').count()) === 1;
      J.send.reload.error = J.send.reload.done ? '' : flat(await page.locator('#sign-error').innerText());
      check(`C5. after a reload (isEnabled() ${J.send.reload.isEnabled}) Send still knows ${label} signs, opens no window to find out, and the payment goes`, J.send.reload.windowsBeforeSigning.length === 0 && kinds(trail).includes('signTx') && J.send.reload.done, JSON.stringify(J.send.reload));
    } else {
      const t0 = Date.now();
      const trail = await drive(() => page.locator('#sign').click(), { until: signOutcome, timeout: 150_000 });
      const left = await chainAccount(expected.rewardAddress);
      J.send.outcome = { windows: kinds(trail), afterMs: Date.now() - t0, sent: (await page.locator('#done').count()) === 1, message: flat(await page.locator('#sign-error').innerText().catch(() => '')), signButtonUsableAgain: await page.locator('#sign').isEnabled().catch(() => null), leftTheAccount: (BigInt(held.controlled) - BigInt(left.controlled)).toString(), seen: trail.find((t) => t.kind === 'signTx')?.seen ?? null };
      await shot(page, 'c5-send-outcome');
      check(`C5. Send with ${label} on the Dev network: the plain "could not find the coins" message, no hang, nothing sent, and it can be tried again`, J.send.outcome.message === cannotFind && J.send.outcome.signButtonUsableAgain === true && J.send.outcome.leftTheAccount === '0', JSON.stringify(J.send.outcome));
      await page.reload({ waitUntil: 'networkidle' });
      J.send.reload = { isEnabled: await page.evaluate((k) => window.cardano[k].isEnabled(), key) };
      const t1 = Date.now();
      J.send.reload.review = await toReview({ ada: 3 });
      J.send.reload.windowsBeforeSigning = windowsSince(t1);
      check(`C5. after a reload Send still knows ${label} signs, and opens no window to find out`, J.send.reload.windowsBeforeSigning.length === 0 && new RegExp(`${label}.*signs this\\. Nothing leaves until it does\\.`).test(J.send.reload.review.status ?? ''), JSON.stringify(J.send.reload));
    }
  });

  await part('C6 a payment request', async () => {
    const person = await payer();
    const made = await person.call('/v1/accounts/requests', { to: { username: W.username }, amounts: { lovelace: '3000000' }, note: 'Tickets' });
    const id = made.request.id;
    J.request = { id, to: made.request.to };
    await go('/activity');
    const asked = page.locator(`#requests .hx-ask[data-request="${id}"]`);
    await asked.waitFor();
    J.request.activitySays = flat(await asked.innerText());
    await shot(page, 'c6-activity-request');
    await asked.getByRole('link', { name: 'Pay' }).click();
    await page.locator('#pay-go').waitFor();
    J.request.paySays = flat(await page.locator('#pay').innerText());
    await page.locator('#pay-go').click();
    await page.locator('#to').waitFor();
    await page.waitForLoadState('networkidle');
    J.request.sendFilledIn = { to: await page.locator('#to').inputValue(), amount: await page.locator('.sr-amount').inputValue(), note: await page.locator('#note').inputValue() };
    check('C6. a payment request shows in Activity, opens as its own page, and fills in Send', new RegExp(`payer_${tag}`).test(J.request.activitySays) && /3/.test(J.request.activitySays) && J.request.sendFilledIn.to === `@payer_${tag}` && Number(J.request.sendFilledIn.amount) === 3 && J.request.sendFilledIn.note === 'Tickets', JSON.stringify(J.request));
    J.request.review = await toReview();
    if (J.request.review.failed) { check('C6. the request reaches the check step', false, J.request.review.failed); return; }
    const trail = await drive(() => page.locator('#sign').click(), { until: signOutcome, timeout: 150_000 });
    const done = (await page.locator('#done').count()) === 1;
    J.request.outcome = { windows: kinds(trail), done, message: done ? '' : flat(await page.locator('#sign-error').innerText()) };
    J.request.statusAfter = (await person.call(`/v1/accounts/requests/one?id=${encodeURIComponent(id)}`)).request?.status;
    await shot(page, 'c6-request-outcome');
    if (adapter.signsOnDevNetwork) check(`C6. paying the request with ${label}: signed in its window, sent, and the request is marked paid for who asked`, done && J.request.statusAfter === 'paid', JSON.stringify({ outcome: J.request.outcome, statusAfter: J.request.statusAfter }));
    else check(`C6. paying the request with ${label} on the Dev network: the same plain message, and the request stays open`, !done && J.request.outcome.message === cannotFind && J.request.statusAfter === 'open', JSON.stringify({ outcome: J.request.outcome, statusAfter: J.request.statusAfter }));
  });

  const X = { email: `${key}-x-${tag}@example.com`, username: `${key}_x_${tag}` };
  await part('C7 the wallet offered to another profile', async () => {
    await call('/v1/sessions/signout', {});
    await emailCode(X.email);
    await heading('Finish your profile').waitFor();
    let trail = await drive(() => pickIn(page).click(), { until: async () => (await saidIn(page)) !== '' || (await heading('One last thing').isVisible()), timeout: 120_000 });
    J.otherProfile = { atSignUp: { windows: kinds(trail), message: await saidIn(page) } };
    await shot(page, 'c7-refused-at-sign-up');
    check(`C7. a second profile, at its wallet step: ${label} is refused, because it is on another profile`, J.otherProfile.atSignUp.message.startsWith(`That ${label} account is already on another profile.`), JSON.stringify(J.otherProfile.atSignUp));
    await devWallet(page, 'Ivan', () => heading('One last thing').waitFor({ timeout: 60_000 }));
    await takeUsername(X.username);
    await go('/profile');
    await page.locator('#wallets').getByRole('button', { name: 'Add a wallet' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a wallet' });
    await pickIn(dialog).waitFor();
    trail = await drive(() => pickIn(dialog).click(), { until: async () => (await saidIn(dialog)) !== '' || (await dialog.count()) === 0, timeout: 120_000 });
    J.otherProfile.fromProfile = { windows: kinds(trail), message: await saidIn(dialog), wallets: (await walletsNow()).map((w) => w.name) };
    await shot(page, 'c7-refused-from-profile');
    check(`C7. the second profile, "Add a wallet" on Profile: ${label} is refused there too, and is not added`, J.otherProfile.fromProfile.message.startsWith('That account is already on another profile.') && !J.otherProfile.fromProfile.wallets.includes(label), JSON.stringify(J.otherProfile.fromProfile));
  });

  await part('C8 out, and in again', async () => {
    await call('/v1/sessions/signout', {});
    await go('/signin');
    await pickIn(page).waitFor();
    let trail = await drive(() => pickIn(page).click(), { until: async () => new URL(page.url()).pathname !== '/signin' || (await saidIn(page)) !== '', timeout: 120_000 });
    await page.waitForLoadState('networkidle').catch(() => {});
    let profile = await me();
    J.again = { windows: kinds(trail), landed: new URL(page.url()).pathname, username: profile?.username, signedInWith: profile?.session?.signedInWith?.kind, pageError: await saidIn(page).catch(() => '') };
    await shot(page, 'c8-signed-in-again');
    check(`C8. signed out, and in again with ${label}: one signature, no connect window, back on Home as the same person`, profile?.username === W.username && J.again.landed === '/' && J.again.signedInWith === 'wallet' && J.again.windows.join() === 'signData', JSON.stringify(J.again));

    // A new sign-in ends the session the browser was carrying: signed in as it is, the page signs in again
    // (what the sign-in page does, called from Home), and the cookie from before must stop working.
    const first = await sessionCookie();
    trail = await drive(() => page.evaluate((k) => {
      window.__again = import('/pages/wallet-pick.mjs').then((m) => m.signInWithWallet(window.cardano[k])).then((r) => ({ signedIn: r?.signedIn ?? null }), (e) => ({ error: String(e?.message ?? e) }));
    }, key), { until: async () => (await page.evaluate(() => Promise.race([window.__again, new Promise((resolve) => { setTimeout(() => resolve(null), 50); })]))) !== null, timeout: 120_000 });
    const answer = await page.evaluate(() => window.__again);
    const second = await sessionCookie();
    profile = await me();
    const old = first ? await fetch(`${base()}/v1/profiles/me`, { headers: { cookie: `${first.name}=${first.value}` } }) : null;
    const now = second ? await fetch(`${base()}/v1/profiles/me`, { headers: { cookie: `${second.name}=${second.value}` } }) : null;
    J.newSession = { windows: kinds(trail), answer, username: profile?.username, cookieChanged: Boolean(first && second && first.value !== second.value), theOneBeforeAnswers: old?.status ?? null, theNewOneAnswers: now?.status ?? null };
    check(`C8. a new sign-in with ${label} in the same browser ends the session before it`, J.newSession.cookieChanged && J.newSession.theOneBeforeAnswers === 401 && J.newSession.theNewOneAnswers === 200 && profile?.username === W.username, JSON.stringify(J.newSession));
  });

  J.problems = problems;
  J.walletsOwnConsoleErrors = walletLines;
  J.cspViolations = violations.filter((v) => /^http:\/\/(localhost|127\.0\.0\.1)/.test(v.page));
  check(`nothing went wrong in the pages along the way with ${label} in the browser: no script error, no console error, nothing the Content-Security-Policy refused`, J.problems.length === 0 && J.cspViolations.length === 0, JSON.stringify({ problems: J.problems.slice(0, 8), cspViolations: J.cspViolations.slice(0, 8), linesTheWalletsOwnScriptLogged: [...new Set(walletLines)].slice(0, 6) }));
  context.off('page', onPage);
  await page.close().catch(() => {});
  keep();
  return J;
}
