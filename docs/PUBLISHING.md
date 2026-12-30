# Publishing the Cardafin Web Wallet to the browser stores

> **Read this first.** The wallet has had **no outside security review**. Its signing code is
> not constant-time. **Sending on mainnet is off** in every package and must stay off until a
> review says otherwise. A public store listing puts the wallet in front of strangers who will
> not read a README. Listing it before a review is the owner's decision, and nobody else's. If
> you list it now, say "test money only" in the first line of every description (the text below
> does), and consider an unlisted or testers-only listing first: every store has one.

Nothing in this repository uploads or submits anything. Everything below is done by the owner,
by hand, with the owner's own store accounts.

A website cannot install a browser extension. The site's "Get the wallet" button opens the
store for the visitor's browser, and the store's own button installs it. So the only thing the
site needs from each store is the address of the listing (last section).

## 1. Make the packages

```sh
npm run wallet:package
```

It writes `dist/wallet/` (git-ignored) and prints each package's path, size and SHA-256. The
same source gives the same bytes, so the hashes can be checked by anyone.

| Store | Upload this | Notes |
|---|---|---|
| Chrome Web Store | `cardafin-web-wallet-1.1.0-chrome.zip` | Also serves Brave, Opera, Vivaldi, Arc and other Chromium browsers. |
| Edge Add-ons | `cardafin-web-wallet-1.1.0-edge.zip` | The same bytes as the Chrome zip: no manifest difference. |
| Firefox Add-ons | `cardafin-web-wallet-1.1.0-firefox.zip` | Firefox manifest: an event page instead of a service worker, the add-on id, Firefox 142 or newer, and the data declaration. |
| Mac App Store (Safari) | `cardafin-web-wallet-1.1.0-safari/` | A folder, not a zip. Apple's converter turns it into an Xcode project (below). No `idle` permission: Safari has none. |

A package holds only what the browser loads: no tests, journeys, documents or fixtures.
`extension/test/package.test.mjs` checks that, and that no package can turn mainnet sending on.

**What ships that you may not expect.** The wallet starts on the **Dev** network, which reads
from `http://localhost:8787`, and offers ten **test wallets** whose phrases are public (they are
refused on mainnet). That is the wallet as it is documented today (`extension/README.md`), so
the packages keep it. For a stranger who installs from a store, a wallet that starts on "Dev"
shows "cannot reach the server" until they switch network. Decide before listing whether the
store build should start on Preprod instead. That is a product change, not a packaging one,
and it has not been made.

## 2. What has been tested, and what has not

| Browser | What was actually run |
|---|---|
| Chrome (Chromium) | Everything: the offline suite, and the real extension clicked through in Chromium (`extension/e2e/*.e2e.mjs`), including from the unpacked Chrome package. |
| Edge, Brave, Opera, Vivaldi, Arc | **Not run.** They load the same package as Chrome. Nothing in the code is known to differ, but none was opened. |
| Firefox | **Not run in Firefox** (it is not installed on the build machine). The package passes Mozilla's linter (`web-ext lint`: 0 errors, 0 warnings). Before uploading, run it once: `npx web-ext run --source-dir <the unzipped firefox package>` and walk through: make a wallet with a throwaway phrase, open a site and check `window.cardano.cardafin`, connect, sign a message, lock. |
| Safari (Mac) | **Not run in Safari.** Apple's converter accepts the folder and the Xcode project builds unsigned. The converter warns about three manifest keys (below). |
| Any phone | **Not supported.** The site says so on phones. |

Things to look at first when you do run them:

- **Firefox, approval window open for a long time.** Firefox runs the background as an event
  page and may stop it after about 30 seconds of quiet. In Chrome an open port from the
  approval window keeps the background alive; Mozilla's documentation says a port does not do
  that in Firefox. If the background stops while a request waits, the request is lost and the
  site gets no answer. Leave an approval window open for a minute and then answer it.
- **Firefox, the screen lock.** Firefox documents `idle` as reporting "active" and "idle" only.
  The wallet's Settings say so there ("may not tell the wallet when the screen locks"). Lock the
  screen with the wallet unlocked and see whether it locked.
- **Firefox, choosing a chain data server.** The permission question is asked after the wallet
  saved the choice; check Firefox still treats that as the same click.
- **Safari, the three converter warnings: `type`, `world`, `incognito`.**
  - `world` (`"MAIN"`) is how a website finds the wallet. Mozilla's compatibility data says
    Safari 18 and newer support it; the converter still warns. If `window.cardano.cardafin` is
    missing on a page in Safari, this is why, and the wallet is invisible to websites there.
  - `type` (`"module"`) is how the background loads its files. Compatibility data says Safari
    16.4 and newer. If the wallet's popup says it cannot reach the wallet, this is why.
  - `incognito: "not_allowed"` is not read by Safari. A person can switch the wallet on in
    Private Browsing. The wallet then refuses every website request from a private window
    itself (`lib/messages.js`), but the page can still see that a wallet is installed.
- **Safari has no screen-lock event.** The wallet's Settings say so there. The timer and
  "Lock now" still lock it.

`extension/THREAT-MODEL.md` ("What differs by browser") has the same list.

## 3. Per store

Prices are what the stores said when this was written; check each before paying. Where it says
"not sure", it was not checked.

### Chrome Web Store

- **Account:** a Google account registered as a Chrome Web Store developer. A one-time
  registration fee (US$5 when last known; not re-checked). Two-step verification is required.
  A publisher can be an individual or a group; a verified publisher site needs the domain in
  Google Search Console.
- **Upload:** the chrome zip, at the Developer Dashboard, "New item".
- **Review:** an extension whose content scripts run on all https sites gets a slower, manual
  review. Expect questions about that; the justification is below.
- **Screenshots:** 1280×800 or 640×400, up to five. The existing pictures are 1200×1200
  (popup) and 760×1200 (approval window), so each must be placed on a 1280×800 canvas first.
  That has not been done.

### Edge Add-ons

- **Account:** a Microsoft Partner Center account enrolled in the Microsoft Edge program.
  Free when last known; not re-checked.
- **Upload:** the edge zip. Same listing text.
- Until it is listed there, Edge users can add it from the Chrome Web Store, and the site's
  button sends them there if only the Chrome link is set.

### Firefox Add-ons (addons.mozilla.org)

- **Account:** a Mozilla account. Free. Two-step verification is required to upload.
- **Upload:** the firefox zip, "Submit a New Add-on", "On this site". Mozilla may ask for
  source code only when a package is minified or built; this one is neither (the files are
  the source), so say that.
- **The add-on id is for good:** `web-wallet@cardafin.com` (`scripts/wallet-package.mjs`,
  `FIREFOX.id`). It is not an email anyone reads, but it cannot be changed after the first
  upload. Change it before, if you want another.
- **The data declaration.** The manifest says the wallet sends "financial and payment
  information" outside the browser, and Firefox shows that when the wallet is added. The
  reason: Mozilla counts any data that leaves the add-on, to anyone. The wallet sends the
  addresses it asks about and the transactions the person signed to the chain data server the
  person chose (Koios unless they change it). cardafin itself receives nothing. Declaring
  "none" would be shorter and, by Mozilla's wording, not true. If Mozilla's reviewer says
  another category fits, change `FIREFOX.data` and package again.

### Mac App Store (Safari)

- **Account:** the Apple Developer Program. A yearly fee (US$99 when last known; not
  re-checked). Needs a Mac with Xcode.
- **Make the project** (it writes outside this repository; choose a folder):

  ```sh
  xcrun safari-web-extension-converter dist/wallet/cardafin-web-wallet-1.1.0-safari \
    --project-location <a folder> --app-name "Cardafin Web Wallet" \
    --bundle-identifier com.cardafin.Cardafin-Web-Wallet --macos-only --copy-resources --no-open
  ```

  With Xcode 27 the converter names the app `com.cardafin.Cardafin-Web-Wallet` whatever
  identifier is given, and the extension after the identifier given. They must match (the
  extension's must begin with the app's) or the build fails at "ValidateEmbeddedBinary". The
  command above matches. To use another identifier, set both targets' identifiers in Xcode.
- **Then, in Xcode:** set your team for both targets, run it, and in Safari turn the extension
  on (Settings, Extensions). Go through the checks in section 2 before archiving. Upload with
  Xcode's Organizer to App Store Connect.
- **Listing:** made in App Store Connect. It asks for an app privacy answer (below), a support
  address and a privacy policy address.
- `--macos-only` is deliberate. The wallet opens its approval in a window of its own, and
  Safari on iPhone has none.

## 4. Listing text

Publisher: **cardafin**. Contact fields are for the owner to fill in:

- Support email: `<owner fills in>`
- Website: `<owner fills in>`
- Privacy policy address: `<owner fills in; the text under "Privacy" below is a start>`

**Name:** Cardafin Web Wallet

**Short description** (109 characters; Chrome allows 132):

> Test money only for now. A Cardano wallet that holds your keys and shows what a website asks before you sign.

**Long description:**

> **Test money only for now.** This wallet has not had an outside security review. Sending on
> Cardano mainnet is switched off: on mainnet it shows what is there and signs you in, and does
> not sign or send a payment. Do not put real funds in it yet.
>
> Cardafin Web Wallet is a Cardano wallet in your browser. It holds your keys and signs. A
> website asks; the wallet shows you, in plain words, what will happen; you say yes or no.
>
> - Keys stay in the wallet. No key, recovery phrase or password is sent anywhere.
> - Nothing is signed that you did not read. Every signature opens a window that says who
>   gets what, the fee, and which site asks.
> - A website sees one account, and only after you connect it.
> - Locked, it knows nothing: everything about you is one encrypted record.
> - It tells nobody anything by itself: no statistics, no prices, no update checks.
> - Send and receive ADA and tokens, stake, vote, keep an address book, and back everything up
>   in one encrypted file.
>
> The wallet shows a recovery phrase once. Write it on paper. It is the only way back to the
> wallet, and it is never typed into a website. Cardafin cannot reset a password or bring a
> wallet back.
>
> Open source, Apache-2.0.

**Category:** Productivity (Chrome has no finance category for extensions; Firefox: "Other" or
"Privacy & Security").

### Permission justifications (from the real manifest)

| Permission | Why |
|---|---|
| `storage` | The wallet's own state in this browser: one encrypted record, and a few settings. |
| `alarms` | The timer that locks the wallet after the time the person chose. |
| `idle` | To lock the wallet when the computer's screen locks. (Not in the Safari package: Safari has no such API.) |
| Content scripts on `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` | Cardano websites find a wallet at `window.cardano` (the CIP-30 standard), on any site, so the entry point must be on every https page. The scripts read nothing from the page and change nothing in it: one defines `window.cardano.cardafin`, the other passes a site's calls to the wallet. Top frame only. |
| `optional_host_permissions` (`https://*/*`, localhost) | Not granted at install. When the person chooses where chain data is read from, the wallet asks the browser for that one host. |
| Remote code | None. Every script is in the package; the content security policy allows scripts from the package only. |
| Single purpose (Chrome asks) | A Cardano wallet: it keeps keys and signs what the person approves. |

### Privacy answers

These are exactly what the wallet does (`extension/README.md`, "What it stores, and where";
`extension/test/network.test.mjs` follows every request it can make).

- **Does the publisher collect data?** cardafin receives nothing from the wallet. There is no
  account, no telemetry, no analytics, no crash reports, no update checks.
- **Does data leave the browser?** Yes, to parties the person chose:
  - To the chain data server for the network in use (Koios by default on public networks;
    Blockfrost with the person's own key, or their own server, if they choose): the addresses
    the wallet asks about, asset ids, a stake address, and the signed transactions the person
    sends. That server also sees the person's IP address, and can tell the addresses belong
    together.
  - To a website the person connected: the addresses of the one account it was given, its
    balance if allowed, public keys if the person ticked that, and the signatures they
    approved.
  - If the person turns token pictures on: requests for those pictures to the one gateway
    they chose.
- **What is never sent:** a recovery phrase, a private key, a password, names, labels, the
  address book.
- **Chrome Web Store "data usage" form:** tick **Financial and payment information**
  (addresses and transactions go to the chain data server). Do not tick the others: no
  personally identifiable information, health, authentication, personal communications,
  location, web history, user activity or website content is collected. Certify all three
  statements (not sold, not used for unrelated purposes, not used for creditworthiness): all
  are true.
- **Firefox:** already in the manifest ("financial and payment information").
- **Apple "App Privacy":** the developer collects no data ("Data Not Collected" refers to what
  the developer or its partners collect; Koios is not a partner of cardafin, the person's
  wallet talks to it directly). Not sure how Apple's reviewers read a third-party chain server
  that the app talks to by default; if they ask, give them the list above.

### Screenshots

Under `e2e/artifacts/industrial-2026-12-24/extension-1.1/` (each has a `.light` and a `.dark`):

1. `popup-19-home.light.png`: what the account holds.
2. `approve-01-connect.light.png`: a website asking to connect.
3. `popup-28-send-review.light.png`: "You pay", the fee, where it goes.
4. `approve-04-sign-in.light.png`: signing in to a website.
5. `popup-45-settings.light.png`: the network, the lock, the wallets.

Look at each before using it: they were taken on the Dev network and show made-up money and
test names, which is right for a "test money only" listing. Do not use
`popup-04-first-run-recovery-phrase` (it shows a phrase, even though a throwaway one) or
`popup-18-add-wallet-test-wallets`. The store icon is `extension/icons/128.png`.

## 5. Switch the site's button on

When a store has accepted the wallet, copy the address of its listing into the server's
settings (`.env`, see `.env.example`) and restart the server:

```sh
CARDAFIN_WALLET_STORE_CHROME=https://chromewebstore.google.com/detail/<name>/<id>
CARDAFIN_WALLET_STORE_EDGE=https://microsoftedge.microsoft.com/addons/detail/<name>/<id>
CARDAFIN_WALLET_STORE_FIREFOX=https://addons.mozilla.org/firefox/addon/<name>/
CARDAFIN_WALLET_STORE_SAFARI=https://apps.apple.com/app/<name>/id<number>
```

Each one switches on by itself. A visitor in that browser then sees "Add to Chrome" (or Edge,
Firefox, Safari) on `/get-wallet`, on the sign-in page when no wallet is found, and in Help.
With no link, the page says the wallet is not in that store yet.

A link is used only if it is https on the store's own site (`chromewebstore.google.com` or
`chrome.google.com`, `microsoftedge.microsoft.com`, `addons.mozilla.org`, `apps.apple.com`).
Anything else is left out, and the server's log says which setting at start. To check what the
pages are told: `curl https://<your site>/wallet-stores.json`.

## What is left, in order

1. Decide whether to list before an outside review (top of this page).
2. Decide whether the store build should start on Dev (section 1).
3. Run the Firefox package in Firefox and the Safari project in Safari (section 2).
4. Open the store accounts; fill in the support email, website and privacy policy address.
5. Put the screenshots on 1280×800 canvases.
6. `npm run wallet:package`, upload each package, paste the listing text.
7. When a listing is live, set its `CARDAFIN_WALLET_STORE_*` link and restart the server.
