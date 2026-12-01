# Two-Year Forecast

A small standalone tool: pull a US-listed company's fundamentals, value it today, and simulate where the price could be in two years.

It has no database. One fixed login (user id and password in the server's `.env`) protects the whole site. Each pull goes live to the data provider (Financial Modeling Prep) and nothing is saved.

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
cp .env.example .env      # put FMP_API_KEY, APP_USER and APP_PASSWORD in it
docker compose --env-file .env up -d --build
# open http://<server>:3100
```

Settings (in `.env`):

| Name | Needed | Meaning |
|---|---|---|
| `FMP_API_KEY` | yes | Financial Modeling Prep key. Stays on the server. |
| `APP_USER`, `APP_PASSWORD` | yes | The one login for the site. In production the site stays closed (error 503) until both are set. Ten wrong attempts from one address lock it out for 15 minutes. |
| `HOST_PORT` | no | Port on the server (default 3100). |

Each pull costs about 20 provider calls (11 company feeds, a peer list, and up to 8 peers).

On the public internet, put it behind HTTPS (for example a Caddy or nginx reverse proxy with a certificate). Without HTTPS the login travels unencrypted.

For development: `npm install`, `npm run dev`, `npm test`.

## Where the calculations come from

The valuation methods, the two-year outlook, and the simulations are copied unchanged from the OptionJournal app
(`lib/fair-value`, `lib/fundamentals`, `lib/monte-carlo`). If a formula changes there, copy the same file here.
Three files are new and specific to this tool:

- `lib/snapshot.ts` and `lib/pull.ts`: turn the provider's answers into one in-memory snapshot (no database).
- `lib/analyze.ts`: feeds the snapshot to the copied calculations.
- `lib/risk.ts`: the month-by-month risk simulation.

Educational estimates, not investment advice.
