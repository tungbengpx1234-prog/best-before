# Best Before demo

Four-step demo Worker. It checks whether a stored fix still applies before a support agent reuses it.

## Build and test

Tested on Node 24.24.0, where node:sqlite is available. Run npm ci first. esbuild is pinned in package.json and package-lock.json. The build does not download packages.

```bash
npm run build
npm test
```

## Configuration

- Model: `@cf/google/gemma-4-26b-a4b-it` on Workers AI, thinking off, `max_tokens` 768, input cap 16,000 characters.
- Retrieval: Meko Cloud `context_search`, up to 5 candidates, in the order Meko returns them.
- Evaluation time: the live time when the visitor submits a ticket.
- Worker name: `best-before`.
- Set `DEMO_MEKO_DATAPACK_ID` to the demo datapack. Set secrets `MEKO_API_KEY` and `IP_HASH_SALT`. Never commit secret values.
- The D1 database id in `wrangler.jsonc` is a placeholder until a new `best-before-caps` database is created.

Decision files, unchanged:

- `src/agent.ts` SHA-256 `52dcdfdbe4b1953f33895bad1d1d6bd65d0ab8f285907c001d781983da69affd`
- `src/rules_extract.ts` SHA-256 `d8dba2c42b3cee13dbe3e7a3944902880565fdf9d89e37cc6cd600639279ef52`

## Search limits and visitor privacy

Apply `migrations/0001_caps_base.sql`, then `migrations/0002_total_cap_and_hashed_visitors.sql`, before deploying. The Worker requires the `IP_HASH_SALT` secret.

- Cumulative limit: 100 searches from activation until 2027-01-18 00:30 UTC+7.
- Daily limit: 40 searches per UTC day for the site.
- Visitor limit: 15 searches in a rolling hour.
- Read aggregate counts with `GET /api/search-caps`. This endpoint does not call Meko or the model.
- D1 stores only HMAC-SHA-256 visitor identifiers derived from the secret and the UTC day. Rows older than two hours are deleted on page visits, search attempts, and count reads.
- Session memories are separated by session and can be cleared with "Clear session memories". Closing the page also requests cleanup.
