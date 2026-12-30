// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What Send, Receive, /pay and /@username share: your accounts with what
// each one holds, how an amount of ADA or of a token is written, the
// receipt, the QR code, and every refusal said in plain words.
// The functions at the top are pure (pay-parts.test.mjs); the ones that
// draw need a page.

import { api } from '../api.mjs';
import { signTxProblem } from '../wallet.mjs';
import { h, ada, adaNumber, qty, dateTime, short, saveFile, modal } from '../kit.mjs';

// ---- names -----------------------------------------------------------

/** "Old shop (heavy) /2": a wallet's account, as every page writes it. */
// `stake`: pass the stake address when the wallet has several accounts, so one whose number the wallet
// never told (Lace and most wallets share no account key) can still be told from the others.
export const accountName = (walletName, index, stake) => (index === null || index === undefined
  ? (stake ? `${walletName} (${String(stake).slice(0, 11)}…${String(stake).slice(-6)})` : walletName)
  : `${walletName} /${index}`);

/**
 * After a wallet was added: which wallet payments to the person's name go to now, in words.
 * `added` is the answer of POST /v1/accounts/wallets/connect. Null when it says nothing of it.
 * `{ moved, text, back }`: `back` is `{ rewardAddress, label }` to switch back, when they moved.
 */
export function receivingWords(added, username) {
  const r = added?.receiving;
  if (!r) return null;
  const name = username ? `@${username}` : 'your name';
  const short = (stake) => `${String(stake).slice(0, 11)}…${String(stake).slice(-6)}`;
  if (!r.moved || !r.was) {
    const other = added.wallet?.id && added.wallet.id !== r.walletId;
    return { moved: false, text: `Payments to ${name} ${other ? 'still ' : ''}go to ${r.walletName}.`, back: null };
  }
  // Another account of the same wallet: by its number. Two wallets of one name: by the start and end of the stake address.
  const same = r.was.walletId === r.walletId;
  const twins = !same && r.was.walletName === r.walletName;
  const call = (x) => (same ? accountName(x.walletName, x.accountIndex, x.rewardAddress) : twins ? `${x.walletName} (${short(x.rewardAddress)})` : x.walletName);
  return {
    moved: true,
    text: `Payments to ${name} now go to ${call(r)}. Before, they went to ${call(r.was)}.`,
    back: { rewardAddress: r.was.rewardAddress, label: `Switch back to ${call(r.was)}` },
  };
}

/** The server's "Grace · Account 1" for a move → "Grace /1". */
export const moveLabel = (label) => String(label ?? '').replace(/ · Account (\d+)$/, ' /$1').replace(/ · Account \?$/, '');

/** Who a payment went to or came from, for a list: "@nadia", "Grace /1", "addr_test1qz…k3f9". */
export function partyName(item) {
  if (item.direction === 'self') return moveLabel(item.counterpart);
  return /^addr(_test)?1/.test(item.counterpart) ? short(item.counterpart, 14, 6) : item.counterpart;
}

/** What the "To" box holds: an address, an email, or a username (with or without @); null for anything else. */
export function recipientOf(text) {
  const t = String(text ?? '').trim();
  if (/^(addr|addr_test)1[0-9a-z]+$/.test(t)) return { address: t };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return { email: t.toLowerCase() };
  const name = t.replace(/^@/, '').toLowerCase();
  return /^[a-z0-9_]{3,30}$/.test(name) ? { username: name } : null;
}

/**
 * What to say of an address the server looked at (`{ valid, reason }` from
 * /v1/accounts/payees), or null when it can be paid as it stands. `network`
 * is this network's name.
 */
export function addressSays(address, network) {
  if (address?.valid) return null;
  return /network id/.test(address?.reason ?? '')
    ? `This address is on another network. This is ${network}, and money sent across would be lost.`
    : 'This is not a whole Cardano address. Check that nothing was cut off when it was copied.';
}

/**
 * The one person whose whole username was typed (without its @, lower case),
 * among those found: [{ username, displayName? }]. Undefined while what is
 * typed is only the beginning of a name.
 */
export const exactPerson = (typed, people) => (typed ? (people ?? []).find((p) => p.username === typed) : undefined);

/** The username a path or query names: "/@grace_k" or "?u=grace_k" → "grace_k". */
export function usernameFrom(pathname, search = '') {
  const m = /^\/@([A-Za-z0-9_]{1,30})$/.exec(pathname);
  if (m) return m[1].toLowerCase();
  const u = new URLSearchParams(search).get('u');
  return u && /^@?[A-Za-z0-9_]{1,30}$/.test(u) ? u.replace(/^@/, '').toLowerCase() : null;
}

/** "On cardafin since November 2026". */
export const sinceText = (ms) => `On cardafin since ${new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(ms)}`;

/** "9E08-C610" from a transaction's hash: the number on its receipt. */
export const receiptNo = (txHash) => (txHash ? `${txHash.slice(0, 4)}-${txHash.slice(4, 8)}`.toUpperCase() : '');

// ---- amounts ---------------------------------------------------------

const ADA = { unit: 'lovelace', name: 'ADA', ticker: 'ADA', decimals: 6, kind: 'ada' };
const hexText = (hex) => { try { return decodeURIComponent(hex.replace(/../g, '%$&')); } catch { return hex; } };

/** What is known about each coin and token, by unit. Starts with ADA; learns from holdings and, when asked, from the explorer. */
export function assetBook() {
  const known = new Map([['lovelace', ADA]]);
  let asked;
  const book = {
    learn(list) { for (const a of list ?? []) if (a?.unit && !known.has(a.unit)) known.set(a.unit, a); return book; },
    get(unit) { return known.get(unit) ?? { unit, name: hexText(unit.slice(56)) || short(unit, 8, 4), ticker: null, decimals: 0, kind: 'token' }; },
    /** Look up the units nobody told us about yet (one request, once). */
    async ensure(units) {
      if (![...units].some((u) => !known.has(u))) return book;
      asked ??= api('/v1/explorer/assets').then((r) => book.learn(r.assets), () => {});
      await asked;
      return book;
    },
  };
  return book;
}

/** "₳4.80", "DRIP 1", "IVN 12.5": ADA with its sign, a token with its ticker in front. */
export function amountText(unit, quantity, book, { sign = '' } = {}) {
  if (unit === 'lovelace') return `${sign}${ada(quantity, { full: BigInt(quantity) % 10_000n !== 0n })}`;
  const a = book.get(unit);
  if (a.kind === 'nft') return `${sign}${a.name}`;
  return `${sign}${a.ticker ?? a.name} ${qty(quantity, a.decimals)}`;
}

/** The number alone, as a person would type it: "72200.93", "12.5". */
export function plainNumber(unit, quantity, book) {
  const text = unit === 'lovelace' ? adaNumber(quantity, { full: true }) : qty(quantity, book.get(unit).decimals);
  return text.replace(/,/g, '');
}

/** What a person typed → the smallest unit as a string; null when it is not a number with at most `decimals` decimals. */
export function toSmallest(text, decimals) {
  const clean = String(text ?? '').trim().replace(/,/g, '');
  if (!/^\d*(\.\d*)?$/.test(clean) || clean === '' || clean === '.') return null;
  const [whole, frac = ''] = clean.split('.');
  if (frac.length > decimals) return null;
  return (BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0')).toString();
}

/** The units of a payment in the order they are shown: ADA first, then the rest as they came. */
export const unitsOf = (assets) => Object.keys(assets ?? {}).sort((a, b) => (a === 'lovelace' ? -1 : b === 'lovelace' ? 1 : 0));

/** The grey second line of a row: "Dec 12, Coffee, and 1 more". */
export function rowNote(date, note, more) {
  return [date, note || null, more > 0 ? `and ${more} more` : null].filter(Boolean).join(', ');
}

// ---- which accounts a payment comes out of -----------------------------

/** How much ADA is kept back when all of it is sent, for the network fee. */
export const FEE_ROOM = 500_000n;

/** What an account can send of a unit: for ADA, less what must stay beside its tokens. */
export const canSend = (account, unit) => BigInt(unit === 'lovelace' ? account.spendable : (account.holdings.get(unit)?.quantity ?? 0));

/** The same, over several accounts. */
export const canSendAll = (accounts, unit) => accounts.reduce((n, a) => n + canSend(a, unit), 0n);

/**
 * The accounts a payment of `amounts` ({ unit: smallest }) comes out of:
 * one account if one holds it all (the one paid from last, else the
 * smallest that does, so savings stay out of sight); else as few as it
 * takes, inside one wallet if one wallet can do it. `prefer` is a stake
 * address. Returns the accounts, or [] when everything together is short.
 */
export function pickAccounts(accounts, amounts, prefer) {
  const need = Object.entries(amounts).map(([unit, q]) => [unit, BigInt(q) + (unit === 'lovelace' ? FEE_ROOM : 0n)]);
  if (!need.some(([unit]) => unit === 'lovelace')) need.push(['lovelace', 2_000_000n]);
  const covers = (list) => need.every(([unit, q]) => canSendAll(list, unit) >= q);
  const alone = accounts.filter((a) => covers([a]));
  if (alone.length) {
    return [alone.find((a) => a.rewardAddress === prefer) ?? [...alone].sort((a, b) => (BigInt(a.spendable) > BigInt(b.spendable) ? 1 : -1))[0]];
  }
  const fewest = (list) => {
    const out = [];
    // The accounts holding the most of what is asked for, first.
    const rest = [...list].sort((a, b) => {
      for (const [unit] of need.filter(([u]) => u !== 'lovelace').concat([['lovelace']])) {
        const d = canSend(b, unit) - canSend(a, unit);
        if (d !== 0n) return d > 0n ? 1 : -1;
      }
      return 0;
    });
    while (rest.length && !covers(out)) {
      // Skip an account that adds nothing still missing.
      const i = rest.findIndex((a) => need.some(([unit, q]) => canSendAll(out, unit) < q && canSend(a, unit) > 0n));
      if (i < 0) break;
      out.push(...rest.splice(i, 1));
    }
    return covers(out) ? out : [];
  };
  const wallets = [...new Set(accounts.map((a) => a.walletId))];
  const within = wallets.map((id) => fewest(accounts.filter((a) => a.walletId === id))).filter((l) => l.length).sort((a, b) => a.length - b.length);
  const preferred = within.find((l) => l.some((a) => a.rewardAddress === prefer));
  return preferred ?? within[0] ?? fewest(accounts);
}

// ---- refusals, in plain words ------------------------------------------

/**
 * Why something was refused, for a person. `error` is an ApiError (code,
 * details) or an Error; `ctx`: { to (what was typed), book, network }.
 */
export function plainError(error, ctx = {}) {
  const reason = error?.details?.reason;
  const who = ctx.to ?? 'That person';
  switch (error?.code) {
    case 'INSUFFICIENT_FUNDS': {
      if (reason === 'picked-coins') return 'The coins you picked do not cover this and the network fee.';
      if (reason === 'nothing-left') return 'After the network fee there would be nothing left to send.';
      // The server worked out what this account holds and what all the person's accounts hold: its sentence says both.
      if (reason === 'other-accounts-have-it' || reason === 'not-enough') return error.message;
      const d = error.details ?? {};
      // `whose`: "the accounts ticked" when the person chose them, "your accounts" when cardafin did.
      // `tokensOnly`: only tokens were asked for, so the ADA in question is what travels with them.
      const whose = ctx.whose ?? 'the accounts ticked';
      if (d.unit && ctx.book) return `Not enough ${ctx.book.get(d.unit).ticker ?? ctx.book.get(d.unit).name} in ${whose}.`;
      if (/tokens back/.test(error.message ?? '')) {
        const more = d.needLovelace ? ` About ${ada(d.needLovelace)} more would do.` : '';
        return ctx.tokensOnly
          ? `Not enough ADA to send this. A little ADA has to travel with a token, and a little has to stay with the tokens you keep.${more} Put some ADA in, then send again.`
          : 'Not enough ADA would be left to keep your other tokens in place. Send a little less ADA.';
      }
      if (d.needLovelace && d.haveLovelace) {
        return ctx.tokensOnly
          ? `Not enough ADA to send this. A little ADA has to travel with a token, and there is a network fee: ${ada(d.needLovelace)} in all, and ${whose} hold ${ada(d.haveLovelace)}. Put some ADA in, then send again.`
          : `Not enough. With the network fee this takes ${ada(d.needLovelace)}, and ${whose} can send ${ada(d.haveLovelace)}.`;
      }
      return `Not enough in ${whose} for this and the network fee.`;
    }
    case 'WRONG_NETWORK': {
      const theirs = error.details?.addressNetworkId === 1 ? 'Mainnet' : 'a test network';
      return `That address is on ${theirs}, and this is ${ctx.network ?? error.details?.network ?? 'another network'}. Money sent across would be lost, so nothing was sent.`;
    }
    case 'INVALID_ADDRESS':
      return /reward|stake/.test(error.message ?? '') ? 'That is a stake address. It earns rewards, and cannot be paid. Ask for an address that starts with addr.' : 'That is not a whole Cardano address. Check that nothing was cut off when it was copied.';
    case 'INVALID_AMOUNT':
      return 'Put in an amount to send.';
    case 'RATE_LIMITED':
      if (reason === 'payer-open' || reason === 'own-open') return 'You have several payments waiting to be signed. Finish one, or wait a few minutes.';
      if (reason === 'invitations-today') return 'You have sent many invitations today. Try again tomorrow.';
      if (reason === 'pair-quotes' || reason === 'payee-open') return `Too many payments to ${who} are not finished yet. Try again in a few minutes.`;
      return reason ? `Too many payments to ${who} are not finished yet. Try again in a few minutes.` : 'Too many tries. Wait a minute.';
    case 'NOT_CONFIGURED':
      return 'Sending is not switched on here yet.';
    default:
  }
  switch (reason) {
    case 'not-found': return /email/.test(error.message ?? '') ? 'Nobody on cardafin can be paid at that email. Ask them for their @username or an address.' : `Nobody on cardafin can be paid as ${who}. Check the spelling.`;
    // The server says which it is: no wallet at all, or a wallet cardafin knows no address of yet.
    case 'cannot-receive': return /cannot be paid yet/.test(error.message ?? '') ? error.message : `${who} cannot be paid yet: they have not added a wallet.`;
    // Paused, or they blocked the payer: the same words either way.
    case 'not-taking-payments': return `${who} is not taking payments right now.`;
    case 'replaced': return 'This payment was replaced by a newer one. Use the newest window.';
    case 'request-paid': return 'This request has been paid already.';
    case 'search-rate': return 'You are searching very fast. Wait a minute, then try again.';
    case 'not-accepted': return `${who} only takes payments from people they have paid.`;
    case 'self': return 'That is you. Choose “My own account” to move money between your accounts.';
    case 'expired': return 'That took longer than 15 minutes, so it was called off. Nothing was sent. Review it again.';
    case 'cancelled': return 'That payment was called off. Review it again.';
    case 'paid': return 'That payment was already sent.';
    case 'retry': return 'The network did not take it. Try once more.';
    case 'submitting': return 'It is still being sent. Wait a moment, then try again.';
    case 'missing-signatures': return 'Your wallet did not sign for every address this comes out of, so nothing was sent. It may not know all of this account. Sign again, or sign another way.';
    case 'need-wallet-address': return 'cardafin does not know an address of that account yet. Open its wallet in this browser, then try again.';
    case 'need-change-address': return 'cardafin does not know where the change of that account goes. Open its wallet in this browser, then try again.';
    case 'need-account-key': return 'This wallet did not share its other accounts with cardafin, so it has one address here. To give out more, press “Share your other accounts” on its wallet page.';
    // The network said the coins are already spent, or they were left out because the last payment is spending them.
    case 'inputs-spent':
    case 'coins-on-their-way': return 'Your last payment is still on its way. Try again in a few seconds.';
    case 'no-account-to-pay-with':
    case 'no-wallet': return 'Add a wallet first, on Wallets.';
    default:
  }
  if (error?.code === 'INVALID_REQUEST' && /different account/.test(error.message ?? '')) return 'It cannot come out of the account it goes to. Untick that account, or choose another to move it to.';
  if (error?.status === 401) return 'You are signed out. Sign in again.';
  if (error instanceof TypeError) return 'Could not reach cardafin. Check your connection and try again.';
  const text = String(error?.message ?? error ?? 'That did not work.');
  return text.charAt(0).toUpperCase() + text.slice(1).replace(/([^.!?])$/, '$1.');
}

/** What a wallet said when asked to sign, for a person. `walletName` is the wallet that should be open. */
export function walletError(error, walletName, label = 'Your wallet') {
  const code = error?.code;
  // CIP-30 says { code, info }; real wallets also throw Errors carrying those, or a bare string.
  const info = typeof error === 'string' ? error : String(error?.info ?? error?.message ?? '');
  // wallet.mjs found the wallet on another account before asking it to sign.
  if (code === 1 && /on another account/.test(info)) return `Your wallet is on another account. Switch it to the account this comes out of (${walletName}), then sign again.`;
  // Our own wallet's words for "none of these keys are mine".
  if (code !== 2 && /does not hold every key|holds none of the keys|cannot sign for this account/i.test(info)) return `The wallet in this browser is not on ${walletName}. Open ${walletName} in your wallet, then sign again.`;
  // The rest: the wallet refused (1), or the person said no (2), kept apart.
  return signTxProblem(error, label);
}

// ---- drawing -----------------------------------------------------------

/**
 * Your accounts with what each holds, in the order of your wallets:
 * { rewardAddress, walletId, walletName, accountIndex, name, linked, hasKey,
 *   lovelace, spendable, holdings: Map(unit → holding) }. Only accounts that
 * are yours by the server's one rule (`yours`: its wallet proved it): the
 * same accounts the totals count. The account your payments land in is one
 * of them. An account you only watch is never offered to pay from, so it is
 * not here at all. Teaches `book` the tokens.
 */
export async function loadAccounts(app, book) {
  const wallets = app.wallets?.wallets ?? [];
  const views = await Promise.all(wallets.map((w) => api(`/v1/accounts/wallet?id=${encodeURIComponent(w.id)}`).catch(() => null)));
  const out = [];
  wallets.forEach((w, i) => {
    for (const s of w.stakeAccounts) {
      if (!(s.yours ?? s.linked)) continue;
      const p = views[i]?.stakeAccounts.find((v) => v.rewardAddress === s.rewardAddress)?.portfolio;
      const lovelace = BigInt(p?.lovelace ?? s.lovelace ?? 0);
      const locked = BigInt(p?.lockedLovelace ?? 0);
      const held = [...(p?.tokens ?? []), ...(p?.nfts ?? [])];
      book.learn(held);
      out.push({
        rewardAddress: s.rewardAddress, walletId: w.id, walletName: w.name, walletApp: w.label, accountIndex: s.accountIndex,
        name: accountName(w.name, s.accountIndex, w.stakeAccounts.length > 1 ? s.rewardAddress : undefined), linked: s.linked, hasKey: s.hasAccountKey,
        lovelace: lovelace.toString(), spendable: (lovelace > locked ? lovelace - locked : 0n).toString(),
        holdings: new Map(held.map((t) => [t.unit, t])),
      });
    }
  });
  return out;
}

/**
 * The receipt. parts: { title, no, status: [dotClass, text], from: [bold, grey…],
 * to: [bold, grey…], lines: [[label, value]], total: [label, value],
 * split: { title, lines }, details: [[label, value]], notes: [node], buttons: [node] }.
 */
export function receipt(parts) {
  const party = (label, lines) => h('div.stack.tight', h('span.muted', label), lines.filter(Boolean).map((t, i) => (i === 0 ? h('b', t) : h('span.muted', t))));
  const line = ([label, value], cls = '') => h(`div.line${cls}`, h('span', label), h('span.num', value));
  return h('div.receipt',
    h('div.row.spread', h('div.stack.tight', h('b', parts.title), parts.no ? h('span.num.rc-no', `No. ${parts.no}`) : null), parts.status ? h('span.status', h(`i.dot${parts.status[0] ? `.${parts.status[0]}` : ''}`), parts.status[1]) : null),
    h('div.parties', party('From', parts.from), party('To', parts.to)),
    h('div', parts.lines.map((l) => line(l)), h('div.line.total.rc-total', h('span', parts.total[0]), h('span.num', parts.total[1]))),
    parts.split ? h('div', h('div.rc-split', parts.split.title), parts.split.lines.map((l) => line(l))) : null,
    parts.details?.length ? h('div', parts.details.map((l) => line(l))) : null,
    parts.notes?.length ? h('div.stack', parts.notes) : null,
    parts.buttons?.length ? h('div.row', parts.buttons) : null);
}

/** The receipt of something in /v1/accounts/activity (sent, received or moved), as receipt() parts. */
export function activityReceipt(item, { me, book }) {
  const sent = item.direction !== 'received';
  const title = item.direction === 'self' ? 'Moved' : sent ? 'Sent' : 'Received';
  const units = unitsOf(item.assets);
  const lines = units.map((u, i) => [i === 0 ? (item.note || 'Payment') : book.get(u).name, amountText(u, item.assets[u], book)]);
  if (sent && item.fee) lines.push(['Network fee', ada(item.fee, { full: true })]);
  const totalAda = BigInt(item.assets.lovelace ?? 0) + (sent && item.fee ? BigInt(item.fee) : 0n);
  const rest = units.filter((u) => u !== 'lovelace').map((u) => amountText(u, item.assets[u], book));
  const total = [totalAda > 0n ? ada(totalAda, { full: totalAda % 10_000n !== 0n }) : null, ...rest].filter(Boolean).join(' + ');
  const at = item.paidAt ?? item.createdAt;
  const text = () => [`cardafin receipt ${receiptNo(item.txHash)}`, `${title}: ${total}`, `From: ${sent ? me : partyName(item)}`, `To: ${sent ? partyName(item) : me}`, ...lines.map(([a, b]) => `${a}: ${b}`), `Date: ${dateTime(at)}`, item.txHash ? `Transaction: ${item.txHash}` : null].filter(Boolean).join('\n');
  return {
    title,
    no: receiptNo(item.txHash),
    status: ['', title],
    from: sent ? [me] : [partyName(item)],
    to: sent ? [partyName(item)] : [me],
    lines,
    total: [sent ? (item.direction === 'self' ? 'Left the account' : 'Left your accounts') : 'Received', total],
    details: [['Date', dateTime(at)]],
    buttons: [
      item.txHash ? h('a.btn.sm', { href: `/explorer?tx=${item.txHash}` }, 'Show in the explorer') : null,
      h('button.btn.sm', { type: 'button', onclick: () => saveFile(`cardafin-receipt-${receiptNo(item.txHash) || item.id}.txt`, text()) }, 'Save receipt'),
    ],
  };
}

/** Open a receipt in a window over the page. */
export function receiptWindow(parts) {
  const m = modal({ title: 'Receipt', body: [receipt(parts)] });
  m.el.classList.add('rc-modal');
  return m;
}

/** A row of a "Sent" or "Received" list: bold name, amount, and the grey line under it. Opens its receipt. */
export function activityRow(item, { me, book }) {
  const units = unitsOf(item.assets);
  const incoming = item.direction === 'received';
  const first = units[0];
  const amount = first ? amountText(first, item.assets[first], book, { sign: incoming ? '+' : '-' }) : '';
  const at = item.paidAt ?? item.createdAt;
  return h('button.item.sr-row', { type: 'button', onclick: () => receiptWindow(activityReceipt(item, { me, book })) },
    h('b.clip', partyName(item)), h(`span.amt${incoming ? '.pos' : ''}`, h('b', amount)),
    h('span.sub', rowNote(new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), item.note, units.length - 1)));
}

/** The QR code of `text` as an element (a bordered white square), or null if it cannot be drawn. */
export async function qrBox(text, label = 'QR code of the address') {
  try {
    const qr = await import('../qr.mjs');
    const box = h('div.sr-qr');
    // toSvg builds markup from numbers only; the label is ours.
    box.innerHTML = qr.toSvg(qr.encode(text, { ecl: 'M' }), { border: 2, dark: '#000000', label });
    return box;
  } catch {
    return null;
  }
}
