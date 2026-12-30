# Where cardafin reads the chain from

Decision: cardafin's chain data comes from **Demeter** (https://demeter.run)
when hosted, or from a **locally hosted equivalent** when not. The local
option matters twice: for anyone who wants to run cardafin without depending
on us or on TxPipe, and for developing on a machine with no internet.

Facts below were checked against Demeter's site and docs and the projects'
repositories on 2026-12-10. Prices, limits and versions move; re-check
before relying on them. "Unconfirmed" means it could not be verified.

## Demeter in one paragraph

Demeter is managed Cardano infrastructure run by TxPipe. You create a
*port*: one API on one network, with its own endpoint and API key. Every
port exists for mainnet, preprod and preview. Its Blockfrost, Kupo and
UTxO RPC ports are served by TxPipe's own node, Dolos, which is also what
you would run locally, so hosted and local can be the same software behind
the same interface.

## What Demeter offers

| Port | Protocol | How a client authenticates | Note |
|---|---|---|---|
| Blockfrost | HTTP REST | `project_id` or `dmtr-api-key` header, or the key as the first label of the host name | Blockfrost-compatible, served by Dolos, not Blockfrost's own backend |
| Ogmios (v6 or v7) | WebSocket, or HTTP JSON-RPC | `dmtr-api-key` header, or key in the host name | Version is fixed per port |
| Kupo v2 | HTTP | `dmtr-api-key` header, or key in the host name | Unspent outputs only |
| UTxO RPC | gRPC over TLS | `dmtr-api-key` metadata header | Sync, query, submit, watch |
| TRP (tx3) | JSON-RPC over HTTP | `dmtr-api-key` header | Free tier only so far |

Endpoint shapes:

```
https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0
wss://cardano-preprod-v6.ogmios-m1.dmtr.host
https://cardano-preprod-v2.kupo-m1.dmtr.host
cardano-preprod.utxorpc-m1.demeter.run:443
```

Getting one: sign in at console.demeter.run, create a port, pick the
network, copy the endpoint and the key.

**Demeter does not host Hydra heads.** Nothing on its site, docs or pricing
offers hydra-node. The head is ours to run; Demeter is the view of Cardano
beside it. See *The head is a second data source* below.

Not in the current docs or pricing: DB-Sync/Postgres, a submit API of its
own, Marlowe, workers. The older docs.demeter.run still describes them and
looks stale.

## Price and limits

Metered per port, in USD, billed monthly.

| Tier | Monthly minimum per port | Per 100,000 requests | Rate limit | Ogmios connections |
|---|---|---|---|---|
| Free | $0 | $0 | 5 requests/second | 1 |
| Flexible | $0 | $0.30 | 20/second | 5 |
| Pro I | $50 | $0.26 | 100/second | 50 |
| Pro II | $150 | $0.23 | 300/second | 150 |

- The free tier needs no card, but the project has to enrol in the
  free-tier programme within 30 days, and a port idle for 90 days may be
  removed. It is aimed at open-source and pre-revenue projects.
- Paid tiers carry a 99.9% monthly uptime commitment; the free tier none.
- Over the limit the answer is `429` with an empty body and no
  `Retry-After`. The scheduler in `capabilities/networks` must not expect
  Blockfrost's JSON error body here.

## How it fits what cardafin already has

cardafin talks to the chain through `@blockfrost/blockfrost-js` and
Lucid Evolution's Blockfrost provider (`src/adapters/lucid`). Demeter's
Blockfrost port is close to a drop-in for both: the base URL goes in as the
custom backend and the key as the project id (Lucid sends it in the
`project_id` header, which Demeter accepts).

What is different from blockfrost.io, and so needs a test before it is
trusted:

- Mempool, `/metrics`, IPFS and NutLink endpoints answer 400. No webhooks.
- `401` and `429` have empty bodies.
- Data is cached: addresses and accounts can lag up to about 20 seconds,
  transactions and assets longer. A balance read straight after a send can
  be stale.
- Very deep pagination is refused. Dolos passes 913 of 1000 of Blockfrost's
  own conformance tests on mainnet; most of the failures are this.
- How far back its history goes is unconfirmed.

**Not done yet, and needed first:** `src/config.ts` derives the Blockfrost
URL from the network name alone. Using Demeter, or anything local, needs
the URL to be a setting. And `ProviderId` in `src/ports/provider.ts` lists
`blockfrost`, `koios` and `maestro`; adding `demeter` is a deliberate port
change (`npm run freeze`). Neither is in this commit.

## Hosting it ourselves

| Option | What it serves | Needs | Licence | Works with no internet |
|---|---|---|---|---|
| **Dolos** (TxPipe) | Blockfrost-compatible API (:3000), Kupo-compatible (:1442), UTxO RPC (:50051), TRP. No Ogmios | Under 2 GB RAM on mainnet; disk unconfirmed | Apache-2.0 | Unconfirmed. It follows a chain and does not produce blocks, so it needs a node to follow |
| **Yaci DevKit** (BloxBean) | A local block-producing devnet, a Blockfrost-compatible API (`localhost:8080/api/v1/`), Ogmios (:1337), optional Kupo, a faucet | RAM unconfirmed | MIT | Yes, once its images are on the machine |
| **cardano-node + Ogmios + Kupo** | The full node, a JSON bridge to it, and an index of outputs | A full node, plus Kupo: up to 2 GB RAM, about 12 GB pruned or 220 GB full on mainnet | MPL-2.0 (Ogmios, Kupo) | Against any local node; no devnet tooling included |
| **Blockfrost RYO** | Blockfrost's real backend, on db-sync and Postgres | 64 GB RAM, 8 cores, 250 GB+ fast disk | Apache-2.0 | Possible, but heavy for one machine |

How these line up with the decision:

- **Same interface, hosted or local: Dolos.** Demeter runs Dolos, so a
  self-hosted Dolos gives the same Blockfrost, Kupo and UTxO RPC surfaces
  with only the address and the key changing. This is the natural
  "locally hosted alternative" for real networks.
- **No internet at all: Yaci DevKit.** It is the only option here that
  makes its own blocks. Its Blockfrost-compatible API covers what building
  and submitting transactions needs, not the whole API, so anything beyond
  that needs checking endpoint by endpoint.
- **Ogmios is the exception.** Dolos serves none, so code written against
  Demeter's Ogmios port has no Dolos equivalent; locally it would need
  Ogmios itself in front of a node. Prefer the Blockfrost or UTxO RPC
  surface for anything that should run in both places.

UTxO RPC is the interface most likely to stay identical across the two: a
gRPC specification with a Node SDK (`@utxorpc/sdk`), implemented by Dolos,
Demeter and cardano-node's built-in RPC. Its deployed version is still
`v1alpha`, so it is a second step, not the first.

## The head is a second data source

Nothing above knows what is inside a Hydra head. That comes from
hydra-node's own API (default port 4001): a WebSocket stream of events,
and over HTTP the current snapshot (`GET /snapshot/utxo`), the head's
state, its protocol parameters, and the deposit and withdrawal calls.

So the token-state view in `capabilities/contracts` will read from two
places: Demeter or its local equivalent for what a person holds on
Cardano, and our hydra-node for what they hold, and have tied up, in the
head. Kupo can index a head as well as a chain (its compatibility table
lists Hydra 0.20 and 0.21; with the current 2.5.0 it is unconfirmed).

## Sources

- https://demeter.run/docs, `/pricing`, `/terms-of-service`, `/free-tier.md`
- https://github.com/txpipe/dolos (and its Blockfrost conformance page)
- https://github.com/bloxbean/yaci-devkit
- https://github.com/CardanoSolutions/ogmios, https://github.com/CardanoSolutions/kupo
- https://github.com/blockfrost/blockfrost-backend-ryo
- https://utxorpc.org
- https://github.com/cardano-scaling/hydra
