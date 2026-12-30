// SPDX-License-Identifier: Apache-2.0
// Load this first in <head>, before any stylesheet, so a page never flashes
// in the wrong theme. With nothing stored the page follows the system (the
// tokens do that by themselves; this file is only for a person's choice).
//
//   CDS.theme            'system' | 'light' | 'dark'
//   CDS.theme = 'dark'   fixes it, and remembers
//   CDS.details          true when "Show details" is on
//   CDS.details = true   shows what is marked .adv, and remembers
(function () {
  var root = document.documentElement;
  var read = function (key) { try { return localStorage.getItem(key); } catch (e) { return null; } };
  var write = function (key, value) { try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch (e) { /* a private window: nothing is kept */ } };
  var apply = function () {
    var theme = read('cardafin:theme');
    if (theme === 'light' || theme === 'dark') root.dataset.theme = theme; else delete root.dataset.theme;
    if (read('cardafin:details') === '1') root.setAttribute('data-details', 'on'); else root.removeAttribute('data-details');
  };
  apply();
  // Added to window.CDS, never put in its place: cds.js, or a page, may have been there first.
  var CDS = (window.CDS = window.CDS || {});
  Object.defineProperties(CDS, {
    theme: { enumerable: true, configurable: true, get: function () { return root.dataset.theme || 'system'; }, set: function (value) { write('cardafin:theme', value === 'light' || value === 'dark' ? value : null); apply(); } },
    details: { enumerable: true, configurable: true, get: function () { return root.getAttribute('data-details') === 'on'; }, set: function (on) { write('cardafin:details', on ? '1' : null); apply(); } },
  });
})();
