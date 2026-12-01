# Two-Year Forecast

A small standalone tool: pull a US-listed company's fundamentals, value it today, and simulate where the price could be in two years.

It has no database and no accounts. Each pull goes live to the data provider (Financial Modeling Prep) and nothing is saved.

## What it shows

| Tab | What it answers |
|---|---|
| Fundamentals | The last eight quarters, valuation ratios, and five years of share price. |
| Fair value | What the business is worth today: up to ten valuation methods and their blend. |
| 2-year forecast | Bear / Base / Bull prices in two years and the single 2-year target. The six inputs are editable. |
| Risk | Month-by-month price range, chance of loss, and typical worst drop. |

Symbol `DEMO` (or the "Try the sample" button) loads an invented company and makes no provider call.

## Run it

```bash
cp .env.example .env      # put your FMP_API_KEY in it
docker compose --env-file .env up -d --build
# open http://<server>:3100
```

Settings (in `.env`):

| Name | Needed | Meaning |
|---|---|---|
| `FMP_API_KEY` | yes | Financial Modeling Prep key. Stays on the server. |
| `APP_PASSWORD` | no | When set, the site asks for this password (any user name). |
| `HOST_PORT` | no | Port on the server (default 3100). |

Each pull costs about 20 provider calls (11 company feeds, a peer list, and up to 8 peers).

For development: `npm install`, `npm run dev`, `npm test`.

## Where the calculations come from

The valuation methods, the two-year outlook, and the simulations are copied unchanged from the OptionJournal app
(`lib/fair-value`, `lib/fundamentals`, `lib/monte-carlo`). If a formula changes there, copy the same file here.
Three files are new and specific to this tool:

- `lib/snapshot.ts` and `lib/pull.ts`: turn the provider's answers into one in-memory snapshot (no database).
- `lib/analyze.ts`: feeds the snapshot to the copied calculations.
- `lib/risk.ts`: the month-by-month risk simulation.

Educational estimates, not investment advice.
