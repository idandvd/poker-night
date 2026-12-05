# Poker night – notes for Claude

Idan's app for his weekly poker night: buy-ins, cash-out count, ganya, shared bills, the WhatsApp message and the running debts. Hebrew, RTL, phone first. Idan is the "bank": everyone who owes transfers to him and he pays everyone who is owed. See [README.md](README.md) for how it is used.

## Where things run
- Site: https://idandvd.github.io/poker-night/ – GitHub Pages from `main` of `idandvd/poker-night` (public repo, code only). A push to `main` is the deploy (about a minute).
- Data: Supabase project "Personal" (`wuagifnxcjpcfqekqzgk`, was Chappy's), schema `poker`, created by [sql/poker.sql](sql/poker.sql). The browser calls `public.poker_list / poker_save` over REST with the public key – no sign-in, Idan's choice (anyone with the address can read and write, like his Eilat site). The tables are closed to the browser; `poker.history` keeps every previous version for restoring by hand. (A Google sign-in was built first and removed; its redirect URL is still listed in Supabase → Auth → URL Configuration, unused.)
- `.github/workflows/keepalive.yml` pings `poker_ping` every 3 days so the free project does not pause.

## Code
- Plain ES modules, no build: `logic.js` (pure calculations – sign convention: positive = in the player's favour), `store.js` (state, undo stack, localStorage copy, saving only changed documents), `app.js` (screens, hash routes, dialogs), `styles.css`.
- Documents: `settings/main`, `player/<id>`, `night/<id>`, `payment/<id>`. A night's `step` is UI state and is not undone; everything else goes through `store.act(label, fn)` so it can be undone.
- Payments: `amount > 0` = the player paid Idan. A transfer is split over the oldest open nights (`allocatePayment`).

## Rules
- The repo is public: no real names of the players, amounts from real nights or e-mail addresses in code, tests or docs. The real players exist only in the database; the code uses made-up names (`DEFAULT_PLAYERS`).
- Every screen change needs: `npm test` and `node tests/ui-check.mjs <path to playwright/index.mjs> <screenshot folder>` (local test mode `?local`, phone viewport).
- Texts are Hebrew; ask Idan before inventing wording he will send to his friends.
