# Two-Year Forecast (repo: montecarlo)

Standalone tool, separate from OptionJournal: pull a stock's fundamentals live from FMP, show fair value today, and simulate a 2-year forecast with a risk view. No database. One fixed login for the whole site (`APP_USER` / `APP_PASSWORD` in the server's `.env`, enforced in `middleware.ts`; never written in source code). Phase 1 covers stocks only; crypto and machine learning are later phases.

## Stack

Next.js 15 (App Router), TypeScript strict, Tailwind. One page (`app/page.tsx` → `components/console.tsx`) and one endpoint (`POST /api/pull`). Every calculation runs in the browser from the snapshot the endpoint returns. Production: the `montecarlo` service in OptionJournal's `infra/docker-compose.yml` (repo `thomaspt74/optionjournal`), behind the shared Traefik proxy at `https://montecarlo.srv898019.hstgr.cloud`; deploy with `cd /root && docker compose up -d --build montecarlo`. The `docker-compose.yml` in this repo is for local use only.

## Rules

- `lib/fair-value`, `lib/fundamentals`, `lib/monte-carlo` and the mappers in `lib/ingest/fmp-fundamentals.ts` are copies of OptionJournal's files. Do not change formulas here; change them in OptionJournal and copy the file across.
- New logic lives in `lib/snapshot.ts`, `lib/pull.ts`, `lib/analyze.ts`, `lib/risk.ts`, `lib/sample.ts`.
- The FMP key stays on the server. Never send it to the browser.
- Mono font for numbers; inline `style={{ color }}` for gain / loss colours; keep screens uncluttered.
- Symbol `DEMO` is an invented company and must always be labelled as sample data.
- `npm test` and `npm run typecheck` must pass before a commit.

## Owner's standing rule after every change

After every change, without waiting to be asked:

1. Merge into `main` and push it to GitHub.
2. Give Cursor deploy instructions: pull `main` in `/root/montecarlo` (name the expected commit), `cd /root && docker compose up -d --build montecarlo`, check the logs.
3. Give UAT testing steps: numbered, click-by-click steps on the live site with the exact values the owner should see.
