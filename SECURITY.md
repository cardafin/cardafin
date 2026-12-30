# Security

**Where it stands.** cardafin and the Cardafin Web Wallet have had **no outside security
review**. Everything runs on test networks with made-up money. On Mainnet the server is
read-only: it refuses every route that builds or sends a transaction
(`403 MAINNET_READ_ONLY`, `src/http/read-only.ts`), and no Web Wallet package can sign or submit
there. Do not put real funds in the Web Wallet.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: open a draft advisory from the
[Security tab](https://github.com/cardafin/cardafin/security/advisories/new). That keeps the
report private until there is a fix.

Please do not open a public issue for anything that could be used against a person's wallet or
a running deployment.

There is no bug bounty. A report is acknowledged, you are told whether it is in scope, and you
are credited in the advisory unless you would rather not be.

## What matters most

- **Keys.** The server holds none: it builds a transaction, a wallet signs it, the server
  submits it. Any way a recovery phrase, a private key or a wallet password leaves the Web
  Wallet (`extension/`), or reaches a log, an error or a response.
- **What the wallet says before it signs.** Any transaction or message for which the approval
  window shows something other than what the signature does: a different amount, receiver, fee
  or token; a hidden output; a website shown under another name.
- **Signing in.** Anything that accepts a wallet signature it should refuse: a replayed nonce,
  a signature made for another site or another network, a key that does not match the address.
- **The Mainnet gate.** Any path that builds, signs or submits on Mainnet.
- **Other websites.** "Sign in with Cardafin", the pay button and signed callbacks
  (`src/capabilities/apps/`, `web/widgets.js`): a website that learns or does more than the
  person agreed to.
- **Being paid by name.** Anything that sends a payment for a name to an address that is not
  that person's.

## Already known

Written down in `docs/SECURITY-REVIEW.md` (what our own two passes found and fixed, and what
is left) and `extension/THREAT-MODEL.md` (what the Web Wallet defends against, and what it does
not). Among what is left: the wallet's signing code is not constant-time. Reports about what is
listed there are welcome as issues.

## Supported versions

Before 1.0, fixes land on `main` and there are no backports.
