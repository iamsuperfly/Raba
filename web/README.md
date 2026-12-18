# Raba web

Scheduled payday on Fiber testnet. Live demo amounts in TUSD, Test Dollar, a self-issued test stablecoin, because the RUSD faucet is down. Not RUSD, not USDC, RUSD ready when it returns. React, Vite, TypeScript, Tailwind. Live app is static files on Vercel, no serverless functions, calling the service at https://regcmnrlrohjnwquatgd.supabase.co/functions/v1/raba-api . That fixed Supabase address forwards to the service behind its current tunnel address, and the supervisor updates the backend row when the tunnel rotates, so rotation needs no site rebuild or repository push.

Run it:

```bash
npm install
npm run dev
```

The app talks to the Raba service at `VITE_RABA_API_URL` (default `http://127.0.0.1:8787`).
If the service cannot be reached at all, the app shows clearly labelled demo data held in the
browser tab, with a notice on screen. Demo data resets on reload and is never shown as live.
A refusal reply from the service (for example payday not due yet) is shown exactly as sent,
and never falls back to demo data.

Get test wallet is the primary route: one click generates a wallet in the
browser, stored in that browser only, with no key shown, downloaded,
exported or recovered anywhere in the app. It signs its own actions in the
browser. Connect existing wallet is the secondary route, through CCC
(`@ckb-ccc/connector-react`) on CKB testnet, JoyID Passkey first, MetaMask
second and SubWallet when CCC offers it. Either wallet is topped up
automatically to 10001 test TUSD once every 24 hours when it opens or
connects, with no signature needed to receive. The wallet address is the
actor identity: employer, runner, or collector. Actions that move money
sign a plain action message, checked by the service. My Groups lists own
groups with countdown, auto-pay state, owed periods, balance, free balance
covers future paydays and held pay. The home and group pages poll
every few seconds so a payday run by someone else appears without
reload, while the countdown ticks on the page. Demo receipts show the
last 5 paydays only. Auto-pay is off for the demo, try it yourself:
it counts down 2 minutes, waits when due, and the next countdown
starts when someone presses Run payday. The demo
payday needs no wallet. Every page is readable with no wallet.

## Service API contract (canonical) and web translation

The service contract is canonical and the web app adapts to it. All translation lives in
`src/api.ts`, so pages only ever see the web shapes below. The service side is documented in
`service/README.md` and `service/src/http.ts`.

Service rules the translation relies on:

- Money is integer base units as strings, 8 decimals: `"100000000"` is 1 unit of the group
  asset, TUSD in the live demo. The web app works in integer cents in fields ending in
  `Cents` (176500 means 1,765.00).
  1 cent is 1000000 base units. Cents convert to base units on send and base units convert
  to cents on receive. Amounts the web app creates are always whole cents, so conversion is
  exact. A sub-cent amount written by another client truncates toward zero for display, and
  the proof checks still compare the full base unit figures first.
- Times from the service are epoch milliseconds. Web shapes use ISO 8601 strings.
- Service errors are a non-2xx status (400, 403, 404, 409, 500) with
  `{ "error": "plain words" }`. The client translates each into an `ApiError` carrying the
  web error shape `{ code, message }`, where code is `validation`, `forbidden`, `not_found`,
  `conflict`, or `service_error`, and message is the plain words exactly as sent.
- Employer only actions send the employer address in the `x-employer-address` header:
  withdraw, people add, change and remove, close, handover start and cancel. Handover accept
  sends `{ newEmployer }` in the body instead.
- A person's one web address field is sorted before sending: a 66 character hex string
  starting `02` or `03` goes as `payeeNodePubkey`, a string starting `fib` goes as `invoice`,
  and anything else goes as `ckbAddress`. `payeeLabel` is the person's name. On receive, the
  web address is `ckbAddress`, else `payeeNodePubkey`, else `payeeLabel`. The service never
  returns the invoice string, only `hasInvoice`, so an invoice only person shows their label.

### Service endpoints used

| Method and path | Body sent | Service returns |
| --- | --- | --- |
| `GET /groups` | | `{ groups: [ServiceGroup] }` |
| `GET /groups/:id` | | `{ group: ServiceGroup }` |
| `POST /groups` | `{ name, employer, people: [{ name, payeeLabel, payeeNodePubkey, ckbAddress, invoice, amountBaseUnits }], periodSeconds, firstPaydayAt, runnerTipBaseUnits }` | 201 `{ group }` |
| `POST /groups/:id/fund` | `{ from, amountBaseUnits }` | `{ group }` |
| `POST /groups/:id/withdraw` | `{ amountBaseUnits }` plus employer header | `{ group }` |
| `POST /groups/:id/people` | one person, as above, plus employer header | 201 `{ group }` |
| `PATCH /groups/:id/people/:personId` | fields to change plus employer header | `{ group }` |
| `DELETE /groups/:id/people/:personId` | employer header | `{ group }` |
| `POST /groups/:id/close` | employer header | `{ group }` |
| `POST /groups/:id/handover/start` | `{ newEmployer }` plus employer header | `{ group }` |
| `POST /groups/:id/handover/cancel` | employer header | `{ group }` |
| `POST /groups/:id/handover/accept` | `{ newEmployer }` | `{ group }` |
| `POST /groups/:id/run` | `{ runner }` | `{ run, payslips, group }`, refusal is an error status |
| `POST /groups/:id/collect-waiting-money` | `{ payslipId, collector }` | `{ payslip, group }` |
| `GET /groups/:id/payslips` | optional `?limit=25` for the demo group | `{ payslips }`, payday tips included with `kind: "tip"` |
| `GET /wallets/:address` | | `{ wallet }` with balance, committed, available and next refill |
| `POST /wallets/:address/auto-topup` | `{}` no signature to receive | `{ wallet, toppedUpBaseUnits, txHash, explorerUrl }` |
| `GET /wallets/:address/groups` | | `{ groups }` |
| `GET /wallets/:address/held` | | `{ payslips }` held for this wallet |
| `GET /groups/:id/proof` | | `{ group, totals, runs, payslips, ledger }` |

Notes on individual calls:

- Create needs an employer wallet address. With no wallet connected the client refuses in
  plain words before sending, because the service requires an employer and a made up employer
  would lock the real owner out of their own group.
- Payday auto-pays by default. Anyone can fund and anyone can run a due payday manually. With no wallet connected, fund sends
  `from: "web funder"` and run sends `runner: "web runner"`. On a real Fiber rail a tip for
  that name cannot be delivered and stays held under it, so connect a wallet to earn the tip.
- Close is confirmed by typing the group name. The service close call takes no confirmation,
  so the client reads the live group and checks the typed name before sending the close.
- The web app collects held pay by person. The client fetches the payslips, finds that person's
  oldest held payslip, and collects it by `payslipId` with the wallet address as collector.
  The service refuses in plain words if the collector is not the person the share belongs to.
- A refused run is translated into the web run result
  `{ ok: false, reason, payslips: [], tipCents: 0, nextPaydayAt }` so the page shows the plain
  reason. A successful run returns the person payslips only, with the tip as `tipCents`.
- The header and footer Proof links point at the healthiest open group
  from `GET /groups`, demo group first, never a fixed id. With no group
  yet they point home. Group lists do not fetch payslips per group; the
  one group being looked at loads its payslips, capped at the last 25
  for the demo group.

### Web shapes and derived fields

Group: `{ id, name, employerAddress, pendingEmployerAddress, status, periodSeconds,
nextPaydayAt, lastPaydayAt, runnerTipCents, balanceCents, owedCents, heldCents, freeCents,
totalPerPeriodCents, runwayPaydays, autoRun, owedPeriods, scheduleLocked, scheduleLockReason, createdAt,
people: [{ id, name, address, amountCents, heldCents, active }] }`.

How each field is derived from the service group:

- `employerAddress` is `employer`, `pendingEmployerAddress` is `pendingEmployer`, `status`
  is `closed` when the service `closed` flag is set, else `open`. People are always
  `active: true`, because the service removes people outright instead of deactivating them.
  Each person's `heldCents` is the sum of their held payslips, so a
  single group read also fetches `GET /groups/:id/payslips`.
- The money split: service `owedBaseUnits` already includes held money and service
  `freeBaseUnits` is floored at zero. The web identity is
  `freeCents = balanceCents - owedCents - heldCents`, where `owedCents` is the unpaid
  started periods total, `unpaidStartedPeriods` times (period total plus payday tip), and
  `heldCents` is the service `totalHeldBaseUnits`, meaning held shares plus any held runner
  tip. `freeCents` is derived by the identity and can be negative when a started payday is
  not funded yet. That negative figure is the shortfall, and the withdraw limit shown is
  never below zero.
- `runwayPaydays` is the service `runwayPeriods`: full paydays the free balance covers
  beyond money already owed, and zero once closed.
- `nextPaydayAt` is the service `nextPaydayAt`, the following period boundary, so the
  countdown always ticks toward the next payday. Deriving it from `processedPeriods`
  put it in the past whenever a group was behind and stuck the countdown on due; owed
  periods carry the due state instead. It is null once closed, and then falls back to
  `firstPaydayAt` plus `processedPeriods` periods. `lastPaydayAt` is the scheduled time of the last
  processed period, or null before the first run.
- `scheduleLocked` is true exactly when the service refuses people changes: a started
  payday is unpaid, or the group is closed. `scheduleLockReason` says which, in plain words.

Payslip: `{ id, groupId, personId, personName, address, periodIndex, amountCents,
status: "paid" | "held" | "claimed", at, paymentHash, explorerUrl, runnerAddress }`. A collected share keeps the stored status `claimed` and is shown as Paid.
Service periods count from 0 and web payday numbers count from 1, so `periodIndex` is the
service `period` plus 1. Payday tip payslips are included in payslip lists, named
`Payday tip`, with the runner as the address and an empty `personId`. The payment hash is a
Fiber payment hash, not a CKB transaction, so `explorerUrl` is always null unless the
service one day sends a real CKB transaction hash. Nullable fields are `null`, never missing.

Ledger entry: `{ id, at, kind: "fund" | "pay" | "held" | "tip" | "withdraw" | "collected",
amountCents, personName, paymentHash, explorerUrl, runnerAddress,
runnerKind: "ours" | "outside" | null, note }`. Service ledger kinds map as `fund` to fund,
`withdraw` to withdraw, `payment_paid` to pay, `payment_held` to held, `payment_claimed` to
collected, `tip_paid` and `tip_held` to tip, and `tip_claimed` to collected. The runner and whether
the runner is ours come from the payslip and run records in the proof data. Fund and withdraw
entries have no runner. `explorerUrl` is null for the same reason as payslips.

Proof: `{ groupId, verified, checks, totals, runners, ledger }`. The service sends totals,
runs with an `ours` flag, payslips and the full ledger, and the client works the checks out
from that data in base units:

- Paid once, together: everyone is paid together in one transaction,
  receipts keep their order, kept run periods are consecutive with no gaps
  (the demo keeps its last runs in full and totals older paydays, so the
  first kept payday is not always payday 1), no person appears twice in
  one payday, and each payday's payslips match its paid and held counts.
- Payslip match: every payslip matches a ledger entry of the right kind and amount, and paid
  payslips also match by payment hash.
- Every cent accounted: funded net of withdrawals equals paid plus held plus payday tips
  plus free plus owed. Paid is people paid plus held shares later collected, payday tips are
  tips paid plus tips still held, held is held shares for people, and free and owed follow
  the group identity above.
- Second run refused: derived from the schedule state. It passes when no started payday is
  unpaid, or when a due payday cannot be paid in full from the balance. It fails, in plain
  words, when payday is due and funded, because a run right now would go through.

`totals.fundedCents` is net of withdrawals and `totals.withdrawnCents` is shown beside it.
Runners are aggregated by address with run counts and last run time, marked ours or outside
from the service `ours` flag. `verified` is true only when every check passes.

Fields the service sends that the web shapes do not carry: `hasInvoice`, payslip
`failureReason`, `attempts` and `feeBaseUnits`, run paid and held counts (used in the checks),
ledger `period` and `payslipId` (used to join records), and the split of collected and held
tip totals (folded into paid and payday tips). Nothing the pages show is invented: a field
with no service source is derived as documented above or left null.

## Brand

Colours sampled from `raba-logo.png` with PIL: deep green `#00613c`, cream `#fcebca`.
Two brand colours only, with darker and lighter shades of the same family for depth.
Fraunces for display, Inter for text, IBM Plex Mono for figures. Fonts are self-hosted
through fontsource packages.
