# Raba web

Scheduled payday on Fiber testnet. Live demo amounts in TUSD, Test Dollar, a self-issued test stablecoin, because the RUSD faucet is down. Not RUSD, not USDC, RUSD ready when it returns. React, Vite, TypeScript, Tailwind. Live app is static files on Vercel, no serverless functions, calling the service on Render.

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

Wallet connect is through CCC (`@ckb-ccc/connector-react`) on CKB testnet, JoyID Passkey first,
MetaMask second and SubWallet when CCC offers it. The connected address is the actor identity:
employer, runner, or claimant. Employer and claim actions sign a plain action message, checked
by the service. My Groups lists own groups with countdown, auto-run state, owed periods,
balance, free balance covers future paydays and held claims. Pages poll every 10 seconds so
automatic paydays and payslips appear without reload. Claim 10001 test TUSD once every 24 hours on Create or My Groups.
The demo payday needs no wallet. Every page is readable with no wallet connected.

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
| `POST /groups/:id/claim` | `{ payslipId, claimant }` | `{ payslip, group }` |
| `GET /groups/:id/payslips` | | `{ payslips }`, runner tips included with `kind: "tip"` |
| `GET /groups/:id/proof` | | `{ group, totals, runs, payslips, ledger }` |

Notes on individual calls:

- Create needs an employer wallet address. With no wallet connected the client refuses in
  plain words before sending, because the service requires an employer and a made up employer
  would lock the real owner out of their own group.
- Payday auto-runs by default. Anyone can fund and anyone can run a due payday manually. With no wallet connected, fund sends
  `from: "web funder"` and run sends `runner: "web runner"`. On a real Fiber rail a tip for
  that name cannot be delivered and stays held under it, so connect a wallet to earn the tip.
- Close is confirmed by typing the group name. The service close call takes no confirmation,
  so the client reads the live group and checks the typed name before sending the close.
- The web app claims held pay by person. The client fetches the payslips, finds that person's
  oldest held payslip, and claims it by `payslipId` with the connected address as claimant.
  The service refuses in plain words if the claimant is not the person the share belongs to.
- A refused run is translated into the web run result
  `{ ok: false, reason, payslips: [], tipCents: 0, nextPaydayAt }` so the page shows the plain
  reason. A successful run returns the person payslips only, with the tip as `tipCents`.
- The header and footer Proof links point at the first group from `GET /groups`, never a
  fixed id. With no group yet they point home.

### Web shapes and derived fields

Group: `{ id, name, employerAddress, pendingEmployerAddress, status, periodSeconds,
nextPaydayAt, lastPaydayAt, runnerTipCents, balanceCents, owedCents, heldCents, freeCents,
totalPerPeriodCents, runwayPaydays, autoRun, owedPeriods, scheduleLocked, scheduleLockReason, createdAt,
people: [{ id, name, address, amountCents, heldCents, active }] }`.

How each field is derived from the service group:

- `employerAddress` is `employer`, `pendingEmployerAddress` is `pendingEmployer`, `status`
  is `closed` when the service `closed` flag is set, else `open`. People are always
  `active: true`, because the service removes people outright instead of deactivating them.
  Each person's `heldCents` is the sum of their held payslips, so group reads also fetch
  `GET /groups/:id/payslips`.
- The money split: service `owedBaseUnits` already includes held money and service
  `freeBaseUnits` is floored at zero. The web identity is
  `freeCents = balanceCents - owedCents - heldCents`, where `owedCents` is the unpaid
  started periods total, `unpaidStartedPeriods` times (period total plus runner tip), and
  `heldCents` is the service `totalHeldBaseUnits`, meaning held shares plus any held runner
  tip. `freeCents` is derived by the identity and can be negative when a started payday is
  not funded yet. That negative figure is the shortfall, and the withdraw limit shown is
  never below zero.
- `runwayPaydays` is the service `runwayPeriods`: full paydays the free balance covers
  beyond money already owed, and zero once closed.
- `nextPaydayAt` is the next unpaid period's due time, derived as `firstPaydayAt` plus
  `processedPeriods` periods, so a due payday reads as due now. The service
  `nextPaydayAt` is the following period boundary once a payday has started, and null once
  closed, so it is not used directly. `lastPaydayAt` is the scheduled time of the last
  processed period, or null before the first run.
- `scheduleLocked` is true exactly when the service refuses people changes: a started
  payday is unpaid, or the group is closed. `scheduleLockReason` says which, in plain words.

Payslip: `{ id, groupId, personId, personName, address, periodIndex, amountCents,
status: "paid" | "held" | "claimed", at, paymentHash, explorerUrl, runnerAddress }`.
Service periods count from 0 and web payday numbers count from 1, so `periodIndex` is the
service `period` plus 1. Runner tip payslips are included in payslip lists, named
`Runner tip`, with the runner as the address and an empty `personId`. The payment hash is a
Fiber payment hash, not a CKB transaction, so `explorerUrl` is always null unless the
service one day sends a real CKB transaction hash. Nullable fields are `null`, never missing.

Ledger entry: `{ id, at, kind: "fund" | "pay" | "held" | "tip" | "withdraw" | "claim",
amountCents, personName, paymentHash, explorerUrl, runnerAddress,
runnerKind: "ours" | "outside" | null, note }`. Service ledger kinds map as `fund` to fund,
`withdraw` to withdraw, `payment_paid` to pay, `payment_held` to held, `payment_claimed` to
claim, `tip_paid` and `tip_held` to tip, and `tip_claimed` to claim. The runner and whether
the runner is ours come from the payslip and run records in the proof data. Fund and withdraw
entries have no runner. `explorerUrl` is null for the same reason as payslips.

Proof: `{ groupId, verified, checks, totals, runners, ledger }`. The service sends totals,
runs with an `ours` flag, payslips and the full ledger, and the client works the checks out
from that data in base units:

- Paid once, in order: run periods run 0, 1, 2 with no gaps, no person appears twice in one
  payday, and each payday's payslips match its paid and held counts.
- Payslip match: every payslip matches a ledger entry of the right kind and amount, and paid
  or claimed payslips also match by payment hash.
- Every cent accounted: funded net of withdrawals equals paid plus held plus runner tips
  plus free plus owed. Paid is people paid plus held shares later claimed, runner tips are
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
ledger `period` and `payslipId` (used to join records), and the split of claimed and held
tip totals (folded into paid and runner tips). Nothing the pages show is invented: a field
with no service source is derived as documented above or left null.

## Brand

Colours sampled from `raba-logo.png` with PIL: deep green `#00613c`, cream `#fcebca`.
Two brand colours only, with darker and lighter shades of the same family for depth.
Fraunces for display, Inter for text, IBM Plex Mono for figures. Fonts are self-hosted
through fontsource packages.
