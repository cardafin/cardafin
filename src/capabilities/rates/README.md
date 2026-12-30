# rates

What ADA is worth in ordinary money, for "Convert".

`GET /v1/rates` → `{ source, at, ada: { USD, EUR, … }, tokens: {} }`.

- On a test network the rates are made up and `source` is `"made-up"`.
- On mainnet they come from `ctx.rates` (`src/adapters/coingecko/rates.ts`). If the source cannot
  be read the answer is 503: a made-up number is never shown next to real money.

node --experimental-strip-types --test 'src/adapters/coingecko/*.test.ts'
