# LicketySplit

**Plan the day's meals in measured servings.**

LicketySplit began as a single HTML file (kept in
[`original/`](original/LicketySplit.html)) that lived in the
ToolShed repo: a master list of foods with serving sizes, saved
"mixes" (meals built from foods), a daily journal organized as
meals × food types, and a shopping-list generator. This repo is
the same app, rebuilt as a small web service in the same shape as
[MyCashDot](https://github.com/dmsweetser/mycashdot): accounts
with passwordless email-code sign-in, data stored server-side per
account, and an installable PWA shell — so the planner works the
same on every device and the data survives the browser.

Repository: `dmsweetser/LicketySplit` · Status: **live since
Dec 28, 2026** on the shared UsefulThings droplet at
**https://162-243-226-59.sslip.io** — an sslip.io name for the
droplet's IP, standing in until the app gets a domain of its own
(it has a real Let's Encrypt certificate, so the PWA and sign-in
work exactly as they will on the real domain). See
[docs/MAINTENANCE.md](docs/MAINTENANCE.md).

## How it works

- **Foods** — each food has a unit (oz, cup, tbsp, lb, g, count),
  a step increment for the +/− buttons, a food type (Protein, Fat,
  Grain, Vegetable, Fruit), and a serving size: the quantity that
  counts as **one serving**. Every new account starts with the
  original app's built-in list of 146 foods.
- **Mixes** — named sets of foods with quantities, of one food
  type. A mix's servings are the sum of quantity ÷ serving size
  across its foods.
- **Journal** — one page per day: Breakfast, Lunch, Dinner, and
  Other, each holding one mix per food type. Apply a saved mix,
  adjust quantities with the steppers, jot notes; the header chip
  totals the meal's servings (green near 1 per type, as the
  original's sidebar did).
- **Shopping list** — pick a date range and the app adds up every
  journal entry in it, grouped by food type, with ×2/×4
  multipliers and check-off as you shop.
- Amounts display as **fractions** (1 1/2, 2/3) or decimals — a
  per-account setting, exactly as the original had it.

## Running it locally

```sh
cp .env.example .env    # defaults are fine for a first look
npm install
MOCK_MODE=1 npm start   # http://localhost:8080
```

Mock mode is the try-out door: sign-in codes appear on
`/mock-outbox` instead of being emailed, so no mail account is
needed. **Never run mock mode on a public server** — anyone who
can reach it can sign in as anyone. Without `MOCK_MODE`, set
`RESEND_API_KEY` and `MAIL_FROM` in `.env` for real emailed codes
(outside production, codes also print to the server console).

## Tests

```sh
npm test
```

Three suites: the sign-in code lifecycle, the quantity/servings
math (shared verbatim with the browser code), and an end-to-end
HTTP run of the whole flow.

## Operating it

Everything about running, backing up, deploying, and fixing this
app is in **[docs/MAINTENANCE.md](docs/MAINTENANCE.md)** — written
to be sufficient on its own.

## License

No license is granted for this code. It is published to be read;
all rights are reserved by the author unless a LICENSE file
appears in this repository saying otherwise.
