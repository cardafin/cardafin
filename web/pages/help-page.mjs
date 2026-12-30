// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /help: the page. On the left a search box and the questions in their
// groups; on the right "The 5-minute tour" to begin with, or one answer.
// /help#change opens an answer. What is said and drawn is in /pages/help.mjs.

import { shell } from '../shell.mjs';
import { h, fill } from '../kit.mjs';
import { GROUPS, answer, search, topicFor, tour } from './help.mjs';

const app = await shell('help', { open: true });

const box = h('input', { id: 'help-search', type: 'search', placeholder: 'Search Help', autocomplete: 'off', spellcheck: false, 'aria-label': 'Search Help', 'aria-controls': 'help-questions' });
const count = h('p.help-count.sr-only', { role: 'status' });
const list = h('nav.help-list', { id: 'help-questions', 'aria-label': 'Questions' });
const all = h('button.btn.help-all', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'help-questions', onclick: () => showList(!side.classList.contains('open')) }, 'All questions');
const side = h('aside.box.help-side', h('div.help-search', h('label.find', { for: 'help-search' }, box), all), count, list);
const article = h('article.box.help-article', { tabindex: '-1' });

function showList(on) {
  side.classList.toggle('open', on);
  all.setAttribute('aria-expanded', String(on));
}

const link = (topic, current) => h('a.help-q', { href: `/help#${topic.id}`, 'aria-current': topic === current ? 'true' : undefined }, topic.q);

function drawList() {
  const current = topicFor(location.hash);
  const typed = box.value.trim();
  if (typed) {
    const found = search(typed);
    count.textContent = found.length ? `${found.length} ${found.length === 1 ? 'answer' : 'answers'}` : 'Nothing found';
    fill(list,
      h('div.help-group', found.length ? `${found.length} ${found.length === 1 ? 'answer' : 'answers'} for “${typed}”` : 'Nothing found'),
      found.length ? found.map((t) => link(t, current))
        : h('p.help-none', `No answer has “${typed}”. Try another word, or `, h('a', { href: '/help' }, 'take the tour'), '.'));
    return;
  }
  count.textContent = '';
  fill(list,
    h('a.help-q.help-tour-link', { href: '/help', 'aria-current': current ? undefined : 'true' }, 'The 5-minute tour'),
    GROUPS.map((g) => [h('div.help-group', g.label), g.topics.map((t) => link(t, current))]));
}

function draw() {
  const topic = topicFor(location.hash);
  drawList();
  if (topic) {
    fill(article, h('a.help-back', { href: '/help' }, '← The 5-minute tour'), answer(topic));
    document.title = `${topic.q} · Help · cardafin`;
    app.crumb({ label: 'Home', href: '/' }, { label: 'Help', href: '/help' }, topic.q);
  } else {
    fill(article, tour());
    document.title = 'Help · cardafin';
    app.crumb({ label: 'Home', href: '/' }, 'Help');
  }
}

function go(hash) {
  history.pushState(null, '', `/help${hash}`);
  showList(false);
  draw();
  scrollTo(0, 0);
  article.focus({ preventScroll: true });
}

box.addEventListener('input', () => { showList(Boolean(box.value.trim())); drawList(); });
box.addEventListener('keydown', (e) => {
  // Enter opens the first answer found; Escape empties the box.
  if (e.key === 'Enter') { const first = list.querySelector('a.help-q'); if (first) { e.preventDefault(); first.click(); } }
  if (e.key === 'Escape' && box.value) { e.stopPropagation(); box.value = ''; showList(false); drawList(); }
});

// A link to another answer (in the list, the tour or the text) or back to the tour opens here.
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="/help"]');
  if (!a || a.target === '_blank' || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  const href = a.getAttribute('href');
  if (href !== '/help' && !href.startsWith('/help#')) return;
  e.preventDefault();
  go(href.slice('/help'.length));
});
addEventListener('popstate', draw);
addEventListener('hashchange', draw);

app.main.append(h('div.help', side, article));
draw();
