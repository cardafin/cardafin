// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The pay screen: who, how much, hold to pay. Built for a thumb.
//
//   /pay                         choose who and how much
//   /pay?to=carol&amount=4.5     a payment request: carol asks for 4.50 ₳
//   /pay?from=bob                open it as bob (the sandbox has no sign-in)

import { api, messageOf } from './api.mjs';
import { adaText, lovelaceOf } from './money.mjs';

/** How long the button must be held, in milliseconds. Long enough not to pay by accident. */
export const HOLD_MS = 700;

/** The link a person shows to be paid: their name and the amount in ADA. */
export function requestLink(origin, to, adaAmount) {
  const lovelace = lovelaceOf(adaAmount);
  if (!lovelace) return undefined;
  return `${origin}/pay?to=${encodeURIComponent(to)}&amount=${adaText(lovelace).replace(/,/g, '')}`;
}

/** What the form can do right now: the amount in lovelace and what would be left, or why not. */
export function check(balanceLovelace, amountText, from, to) {
  const amount = lovelaceOf(amountText);
  if (String(amountText).trim() === '') return { ok: false, error: '' };
  if (!amount) return { ok: false, error: 'Enter an amount of ADA, like 4.50.' };
  if (from === to) return { ok: false, error: 'That is paying yourself.' };
  const left = BigInt(balanceLovelace) - BigInt(amount);
  if (left < 0n) return { ok: false, error: `You have ${adaText(balanceLovelace)} ₳ to spend.` };
  return { ok: true, amount, left: left.toString(), error: '' };
}

const $ = (id) => document.getElementById(id);

async function start() {
  const params = new URLSearchParams(location.search);
  const asked = { to: params.get('to'), amount: params.get('amount') };
  let people = [];
  let from = params.get('from');

  const option = (value) => Object.assign(document.createElement('option'), { value, textContent: value });
  const balance = () => people.find((p) => p.party === from)?.balance.lovelace ?? '0';

  function update() {
    const result = check(balance(), $('amount').value, from, $('to').value);
    $('error').textContent = result.error;
    $('left').textContent = result.ok ? `${adaText(result.left)} ₳` : '—';
    $('hold').disabled = !result.ok;
    return result;
  }

  async function load() {
    const head = await api('/v1/contracts/head');
    people = head.parties.filter((p) => !p.party.includes('-labs'));
    if (!people.some((p) => p.party === from)) from = people.find((p) => p.party !== asked.to)?.party ?? people[0].party;
    $('from').replaceChildren(...people.map((p) => option(p.party)));
    $('from').value = from;
    const keep = $('to').value || asked.to;
    $('to').replaceChildren(...people.filter((p) => p.party !== from).map((p) => option(p.party)));
    if (keep && keep !== from) $('to').value = keep;
    $('me-initial').textContent = from.charAt(0).toUpperCase();
    $('balance').textContent = `${adaText(balance())} ₳`;
    updateAskLink();
    update();
  }

  function updateAskLink() {
    const link = requestLink(location.origin, from, $('ask-amount').value);
    $('ask-link').textContent = link ?? 'Enter an amount.';
    $('ask-copy').disabled = !link;
  }

  async function payNow() {
    const result = update();
    if (!result.ok) return;
    const to = $('to').value;
    $('hold').disabled = true;
    try {
      await api('/v1/contracts/pay', { method: 'POST', body: { as: from, to, unit: 'lovelace', amount: result.amount } });
      navigator.vibrate?.(30);
      $('pay-form').hidden = true;
      $('done').hidden = false;
      $('done-title').textContent = `Paid ${adaText(result.amount)} ₳ to ${to}`;
      $('done-text').textContent = `No fee. ${adaText(result.left)} ₳ left to spend.`;
      await load();
    } catch (error) {
      $('error').textContent = messageOf(error);
      $('hold').disabled = false;
    }
  }

  // Hold to pay: the button fills while it is held and pays when full. Letting go early cancels.
  let timer;
  const hold = $('hold');
  const release = () => { clearTimeout(timer); timer = undefined; hold.classList.remove('holding'); };
  const press = () => {
    if (hold.disabled || timer) return;
    hold.classList.add('holding');
    timer = setTimeout(() => { release(); payNow(); }, HOLD_MS);
  };
  hold.addEventListener('pointerdown', press);
  for (const type of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) hold.addEventListener(type, release);
  hold.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) press(); });
  hold.addEventListener('keyup', release);
  hold.addEventListener('contextmenu', (e) => e.preventDefault());
  $('pay-form').addEventListener('submit', (e) => e.preventDefault());

  $('amount').addEventListener('input', update);
  $('to').addEventListener('change', update);
  $('from').addEventListener('change', (e) => { from = e.target.value; load(); });
  $('ask-amount').addEventListener('input', updateAskLink);
  $('ask-copy').addEventListener('click', async () => {
    await navigator.clipboard?.writeText($('ask-link').textContent);
    const t = $('toast');
    t.textContent = 'Link copied';
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 2000);
  });
  $('again').addEventListener('click', () => { $('done').hidden = true; $('pay-form').hidden = false; $('amount').value = ''; update(); $('amount').focus(); });

  await load();
  if (asked.to && people.some((p) => p.party === asked.to) && asked.to !== from) {
    $('asked').hidden = false;
    $('to-field').hidden = true;
    $('asked-name').textContent = asked.to;
    $('asked-initial').textContent = asked.to.charAt(0).toUpperCase();
  }
  if (asked.amount && lovelaceOf(asked.amount)) $('amount').value = asked.amount;
  update();
}

if (globalThis.document?.getElementById('pay-form')) start().catch((error) => { document.getElementById('error').textContent = messageOf(error); });
