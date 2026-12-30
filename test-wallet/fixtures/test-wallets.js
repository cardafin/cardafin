// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// TEST WALLETS — THROWAWAY. These recovery phrases were generated for
// cardafin's test setup and have never held funds on any real network. Never
// send real ADA to them. Written by scripts/test-wallets.mjs.

export const TEST_WALLETS = [
  {
    "id": "alice",
    "name": "Alice",
    "color": "#72bbec",
    "accounts": 2,
    "description": "Everyday wallet: two stake accounts, both delegated, ADA and a few tokens on receive and change addresses.",
    "mnemonic": "album album album album album album album album album album album album album album album album album album album album album album album borrow"
  },
  {
    "id": "bob",
    "name": "Bob",
    "color": "#6fd3a2",
    "accounts": 1,
    "description": "NFT collector: twenty NFTs on twenty addresses, and one hidden at address 57.",
    "mnemonic": "bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon bacon"
  },
  {
    "id": "carol",
    "name": "Carol",
    "color": "#efb38c",
    "accounts": 1,
    "description": "Enterprise addresses: funds with no stake part, one hidden at enterprise index 33.",
    "mnemonic": "cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin cabin boss"
  },
  {
    "id": "dave",
    "name": "Dave",
    "color": "#c6a4f2",
    "accounts": 1,
    "description": "Brand new: nothing on chain yet.",
    "mnemonic": "dance dance dance dance dance dance dance dance dance dance dance dance dance dance dance dance dance dance dance dance dance dance dance artefact"
  },
  {
    "id": "erin",
    "name": "Erin",
    "color": "#f08a9c",
    "accounts": 4,
    "description": "Four stake accounts in four pools, and the gap-limit edge cases: gaps of 19 and 20, a used-then-emptied address.",
    "mnemonic": "eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle eagle bitter"
  },
  {
    "id": "frank",
    "name": "Frank",
    "color": "#e6d27a",
    "accounts": 1,
    "description": "Hides funds deep: receive addresses 50 and 99, change 75, enterprise 99.",
    "mnemonic": "fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric fabric bird"
  },
  {
    "id": "grace",
    "name": "Grace",
    "color": "#9fd8ff",
    "accounts": 2,
    "description": "Freelancer: paid by several people in ada and DRIP over two weeks; pays rent weekly; savings in account 1.",
    "mnemonic": "garden garden garden garden garden garden garden garden garden garden garden garden garden garden garden garden garden garden garden garden garden garden garden assault"
  },
  {
    "id": "heidi",
    "name": "Heidi",
    "color": "#ff9fc6",
    "accounts": 1,
    "description": "Café: many small payments coming in, a daily float, a weekly sweep to the supplier.",
    "mnemonic": "habit habit habit habit habit habit habit habit habit habit habit habit habit habit habit habit habit habit habit habit habit habit habit awesome"
  },
  {
    "id": "ivan",
    "name": "Ivan",
    "color": "#b6e37a",
    "accounts": 1,
    "description": "Token trader: minted his own IVN token, trades DRIP, PLOT and IVN with the others.",
    "mnemonic": "ice ice ice ice ice ice ice ice ice ice ice ice ice ice ice ice ice ice ice ice ice ice ice afford"
  },
  {
    "id": "judy",
    "name": "Judy",
    "color": "#d0b3ff",
    "accounts": 2,
    "description": "Saver: a cold wallet that only receives, on enterprise addresses, once a week.",
    "mnemonic": "jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket jacket advice"
  }
];
