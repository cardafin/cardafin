# Cardafin Web Wallet: threat model

Version 1.1.0. This says who the wallet defends a person against, what it promises against each,
and — as plainly — what it cannot do. Every promise names the test that holds it
(`node --test 'extension/test/*.test.mjs'`). Where a promise is in the logic but a screen still has
to show it, that is said too.

Nothing here has been audited by anyone outside. The signing code is BigInt arithmetic and is not
constant-time. **Test money only**, until that changes.

## What a private wallet must guarantee

Worked out from nothing, before looking at the code:

1. **Keys never leave, and are never readable at rest.** Not to a site, not to a server, not to a
   file, not to the clipboard. The one exception is a person asking to see their own recovery
   phrase, after the password.
2. **Nothing is signed that the person did not read.** What the window says a transaction does is
   what it does; what the wallet cannot read is called unreadable, never guessed at.
3. **A locked wallet knows nothing.** Someone holding the computer, or a copy of the browser
   profile, without the password learns that a wallet exists and no more: not what it holds, not
   its addresses, not which sites it uses, not who it pays.
4. **The wallet tells nobody anything by itself.** No telemetry, no prices, no pictures, no
   update checks. The only requests are the ones needed to read the chain and send a
   transaction, to a host the person chose.
5. **Sites cannot join the dots.** A site sees one account. Two sites given two accounts cannot
   tell they are one person. A payment does not tie addresses together that nothing tied before
   without the person being told first.
6. **The person can leave.** Everything can be backed up (encrypted) and brought back, and the
   keys are standard (BIP-39, CIP-1852), so another wallet opens them.

## Who it defends against

### 1. A malicious website

*It can:* call anything on `window.cardano.cardafin`, as often as it likes, with any arguments;
run any script in the page; imitate another site's look; ask for a signature on anything.

*The wallet guarantees:*

- The site is who Chrome says it is, never who it says it is: the origin is the sender Chrome
  reports, top frame only (`lib/messages.js senderOf`; messages.test "who sent it").
- Every message is checked for what it is, twice (the content script, then the worker), before
  the wallet's rules see it: a known method, a short list of plain arguments, bounded size and
  depth (messages.test: 6,000 made-up messages; the two checkers agree on 2,500 more).
- Before it is connected a site learns nothing but that the wallet is installed. After, it sees
  **one account**: its addresses, and — only if allowed — its balance. Not the person's other
  accounts (sites.test "a site cannot learn of the person's other accounts"), not coins the
  person froze, not private addresses.
- Three levels of access, chosen when connecting and changeable later: addresses only /
  addresses and balance / may also ask for signatures. **No level signs without asking.**
- A signature always opens a window, the window always says what the transaction does from the
  wallet's own reading of it, and a yes does not count in its first 600 ms.
- A transaction of another network is not signed; nor one that spends a frozen coin; nor, with a
  daily limit set for the site, one that goes over it or cannot be put a figure on.
- At most 3 requests wait per site and 10 in all; more than 10 a minute and the site is refused
  for a minute.
- A permission not used for 30 days (the person chooses) has run out.
- Look-alike names are said before the person connects: the same letters in another alphabet, a
  name one or two letters from a site they use or from cardafin's own, cardafin's name borrowed
  inside another (origins.test; sites.test "a look-alike…"). Plain http is refused unless it is
  this computer.

*It cannot:* stop a person approving something bad that is described truthfully. Nor recognise a
phishing copy of a site the person has never connected to: to the wallet that is a first-time
site, and the window says "first time" for exactly that reason. Nor hide that it is installed:
`window.cardano.cardafin` is there on every https page (see "Left open").

### 2. A phishing copy of cardafin

*It can:* look exactly like cardafin.com and ask for the same signatures.

*The wallet guarantees:* cardafin's sign-in message names the site it is for, and a site asking
for a signature made for another site gets a warning window, not a friendly one
(`lib/explain.js`, explain.test). A name that looks like cardafin.com and is not is flagged
`suspicious` in the connect window. A copy gets no access the real site had: permissions are per
origin.

*It cannot:* stop someone typing their recovery phrase into a web page. The wallet never asks for
it on a page; nothing can make a page not ask.

### 3. The cardafin server

*It can:* do anything a website can; and it is the site most people will connect.

*The wallet guarantees:* it is a website like any other. It learns what it is given: one account,
or — if the person ticks it — every account's public keys. No code in the wallet calls a
cardafin server (manifest.test "no code that calls a cardafin server is loaded"); on public
networks chain data comes from the provider the person chose, not from cardafin.

*It cannot:* un-tell cardafin what the person chose to share with it.

### 4. A malicious or compromised chain-data provider

*It can:* lie about what coins exist, withhold them, say a payment arrived that did not; see
every address the wallet asks about, when, and from which IP address.

*The wallet guarantees:*

- Keys are found by derivation, never from what a provider says: a provider cannot make the
  wallet sign with a key for somebody else's coin, or treat a stranger's address as its own.
- What the wallet signs is the bytes it was given, read by its own reader. A provider's answer
  changes only the "You pay" line — and when a coin cannot be looked up, the window says it
  cannot say what leaves, rather than guess (fuzz.test, the 150 made-up transactions).
- A provider is given addresses, asset ids, a stake address and signed transactions. Never a
  key, a name, a label or a password (manifest.test, network.test).
- The person chooses it: their own node, Koios, or Blockfrost with their own key. The wallet
  says which host is asked. Address scans stop 20 addresses past the last used one and never
  name one further along (scan.test).

*It cannot:* check that a provider tells the truth. A lying provider can show a wrong balance or
hide a payment; it cannot take money. And **any provider asked about your addresses learns they
belong together**, and your IP address. Only a node of your own avoids that.

### 5. Someone watching the network

*It can:* see which hosts the browser talks to and when.

*The wallet guarantees:* https to every public host; nothing but the chosen provider (and, if the
person turns pictures on, one gateway they chose) is ever contacted — every request the wallet
can make is followed to its host in network.test.

*It cannot:* hide that the browser talks to a Cardano provider, or how often. The wallet has no
Tor or proxy of its own. And the chain is public: every payment, forever.

### 6. Another browser extension

*It can:* with permission for all sites, read and change any web page — including what a dApp
shows and the calls it makes to the wallet.

*The wallet guarantees:* no other extension or page can message it (`externally_connectable` is
absent), frame or load its pages (no `web_accessible_resources`, `frame-ancestors 'none'`), or
read its storage. An extension that rewrites a dApp can change what the dApp *asks*; the wallet's
window still shows what the transaction *does*.

*It cannot:* defend the page a person is looking at. An extension that can change every site can
show a false address to copy. The address book's "checked" mark and the look-alike check on
recipients are the wallet's only answer to that.

### 7. Someone with a few minutes at the computer

*Locked, the wallet guarantees:* nothing to see. Its own pages get no wallets, no sites, no
activity (lock.test "locked, the wallet knows nothing"). Wrong passwords: three free, then a wait
doubling from 5 seconds to 15 minutes, kept across restarts.

*Unlocked, the wallet guarantees:* every signature still needs a yes; the recovery phrase and a
backup need the password again; it locks itself after the time chosen, when the browser starts,
when the computer's screen locks (where the browser says so: see "What differs by browser"), and on
the lock shortcut (lock.test "what locks it").

*It cannot:* stop a person at an unlocked wallet from sending a payment. That is what a lock is
for; the default is 15 minutes.

### 8. Malware that reads the browser profile, or a copy of the disk

*The wallet guarantees:* what is on disk is the vault's parameters, the network, a few settings
and **one encrypted record**. No name, no public key, no address, no site, no contact, no label
(storage.test, lock.test "on disk…"). The key is PBKDF2-HMAC-SHA256 with as many rounds as take
about half a second on the computer the vault was made on, never under 600,000; AES-256-GCM, a
new nonce every write, bound to the vault and to what the record is (vault.test). While unlocked
the key is in `chrome.storage.session` — memory, never disk — or, if the person chooses, only in
the worker's own memory.

*It cannot:* resist a weak password. PBKDF2 is not memory-hard; someone with the disk and a rack
of graphics cards guesses fast. A long password is the defence. Why not Argon2id: `lib/vault.js`.

*It cannot at all:* defend against malware running as the person **while the wallet is
unlocked**. That malware can read the browser's memory, log the password as it is typed, or
drive the wallet. No browser extension can. A hardware wallet can; this wallet does not support
one yet.

## What is public whatever the wallet does

- Every transaction, address and amount on the chain, forever.
- Ordinary Cardano addresses carry the account's stake key: **all of an account's ordinary
  addresses are publicly one account**. A new address each time does not hide that.
- So the wallet offers **private addresses** (no stake part). Nothing on the chain ties one to
  the account or to another. They earn no staking rewards, and only this wallet lists them.
  Spend one together with anything else and they are tied for good — the wallet avoids that
  (`lib/coins.js`) and says so first when it cannot.

## Choices made, and their cost

| Choice | Why | Cost |
|---|---|---|
| PBKDF2, not Argon2id | No Argon2 in WebCrypto. An implementation would be shipped code (WebAssembly needs `wasm-unsafe-eval`; JavaScript is slow), and none could be brought in audited, licensed and with vectors under this project's rules. | Not memory-hard. Rounds are raised instead and stored per vault, so the KDF can be changed later without a new format. |
| The vault key waits in `chrome.storage.session` | Chrome stops an idle worker after about 30 seconds. Memory-only would mean the password again every half minute. | A program that can read the browser's memory can read it — as it could read the worker's. "Worker memory only" is a setting for those who prefer the prompts. |
| Encrypting that session copy under a second key | Not done. | The second key would sit beside it. It would look like protection and be none. |
| A locked wallet cannot say whether a site is connected | Who is connected is private. | `enable()` on a locked wallet opens the unlock window first, for any site. A site can make that window appear (within the rate limits); it learns nothing from it. |
| One account per site, fixed | So sites cannot be joined up. | Switching account in the popup no longer changes what a site sees. It is changed per site, in the wallet. |
| "Private payments" is on for cardafin's own site | Being paid by name is what cardafin is for, and without it every payer sees an ordinary address that carries the account's stake key — and so everything the account holds. | cardafin gets one public key: of a receiving account kept for it alone. It can list that account's addresses and what was paid there; it learns nothing of the other accounts from it, and cannot spend. Money there is on addresses other wallet apps do not look at: only this wallet (or its backup) shows it. An account added later takes the next number, so another app restoring the same words may not find it by itself. |
| Private coins are not shown to sites | A dApp would spend them with the rest. | A private coin is spent from the wallet itself. |
| Token pictures off | A picture is a request to somebody's server. | Tokens show without pictures until the person turns them on; then IPFS pictures only, through one gateway. |
| Not allowed in private windows | A private window sharing the wallet would be tied to the person by it. | No wallet in private windows. |
| Chain data from Koios unless changed | A wallet must read the chain from somewhere on first use. | Koios learns the addresses asked about. The wallet says so and offers Blockfrost with your own key, or your own server. |

## What differs by browser

The wallet is one code base. Chrome, and the browsers built on it, are the only ones it has been
run in; `docs/PUBLISHING.md` says what was and was not tested. Where a browser cannot give a
protection, the wallet says so in that browser.

| Protection | Chrome, Edge, Brave, Opera, Vivaldi, Arc | Firefox | Safari |
|---|---|---|---|
| Locks when the computer's screen locks | Yes (`idle` reports "locked"). | **Not promised.** Firefox documents "active" and "idle" only. The wallet listens all the same, and Settings say it may not hear. The timer locks it either way. | **No.** Safari has no such event. Settings say so in place of the switch. The timer and "Lock now" lock it. |
| Never runs in a private window | Yes (`"incognito": "not_allowed"`). | Yes, the same key. | **Safari does not read that key**, and a person can switch the wallet on in Private Browsing. The wallet then answers no website from a private window (`lib/messages.js senderOf`; messages.test "who sent it"). A page there can still see that a wallet is installed. |
| A request waits for as long as the person takes | Yes: the open approval window keeps the worker alive. | **Not verified.** Firefox runs the background as an event page and its documentation says an open port does not keep one alive. If it stops, the waiting request is lost: nothing is signed, and the site gets no answer. | Not verified. |
| The key waits in memory-only storage | `storage.session`. | The same API. | The same API. Not verified. |

Nothing is weaker in a way that signs or shows more: every difference above fails towards the
wallet doing less.

## Left open

- **Hardware wallets.** Not supported. Against malware on the computer this is the only real
  defence, and it is missing. `ARCHITECTURE.md` says what the Ledger integration needs.
- **Hiding the wallet from sites until clicked.** `window.cardano.cardafin` is on every https
  page, so any site can tell the wallet is installed. Hiding it needs the page-world script to
  wait for the worker, which makes it late for sites that look at load time. Specified in
  `ARCHITECTURE.md`; not built.
- **Shared (multi-signature) wallets**, **burning tokens**: specified, not built.
- **The clipboard.** An address copied is cleared after a minute only while the popup stays
  open and has focus (`lib/clipboard.js`). A popup that closes takes its timer with it.
- **The password is a JavaScript string** while it is being used. It cannot be wiped; it is
  dropped and left to the garbage collector.
- **No outside audit.** See the top of this page.
