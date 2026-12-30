#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Writes web/living.css from web/living-world.mjs. The site has no build
// step and may not style anything from script (its Content-Security-Policy),
// so where each layer of a picture is, and how it moves, has to be a file.
// Run this after changing a picture; web/living.test.mjs fails until you do.
//   node scripts/living-css.mjs

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { livingCss } from '../web/living-world.mjs';

const file = fileURLToPath(new URL('../web/living.css', import.meta.url));
const text = livingCss();
writeFileSync(file, text);
console.log(`web/living.css: ${text.split('\n').length} lines, ${Math.round(text.length / 1024)} KB`);
