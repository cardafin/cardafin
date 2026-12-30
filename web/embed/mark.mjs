// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The cardafin mark, for a frame: the same drawing as the rail's (shell.mjs),
// without loading the rest of the shell into somebody else's page.

export function mark() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 26 26');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const [d, stroke, width] of [['M19 8.2a7.4 7.4 0 1 0 0 9.6', '#9FB4E0', '2.6'], ['M15.6 10.6a3.6 3.6 0 1 0 0 4.8', '#FFFFFF', '2']]) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('stroke', stroke);
    p.setAttribute('stroke-width', width);
    svg.append(p);
  }
  return svg;
}
