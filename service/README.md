# Raba payday service

Scheduled payday on Fiber testnet. An employer sets up a group of people,
funds it, payday runs automatically when a period is due, and anyone can also run it manually and earn a small
runner tip. Amounts are in the group asset with 8 decimals, stored and
sent as integer base units (1 unit = 100000000 base units). The live demo
pays TUSD, Test Dollar, a self-issued test stablecoin deployed following
organiser guidance because the RUSD faucet is down. It is not RUSD and not
USDC. Raba is RUSD ready when the faucet returns: the asset is config.
Money is never a floating point number anywhere in this service.

## How to run

Needs Node 24.

```sh
npm install
npm test
npm run typecheck
npm start
```

`npm start` listens on `PORT` (default 8787) and talks to a local Fiber
node (fnn) for payments. For a local demo with no node, set
`RABA_RAIL=fake` on purpose: payments then succeed on a test rail that
sends nothing real, and the log says so plainly. The fake rail is never
used by default.

## Environment

Names only in `.env.example`, values stay out of git.

| Name | Meaning |
| --- | --- |
| `PORT` | HTTP port, default 8787 |
| `RABA_DATA_DIR` | Where the local SQLite database lives, default `./data` |
| `RABA_SUPABASE_URL`, `RABA_SUPABASE_SERVICE_ROLE_KEY` | Persistent hosted state in the service-only `raba_state` table. Set both on the host, values never in git |
| `FIBER_RPC_URL` | fnn JSON-RPC address, default `http://127.0.0.1:8227` |
| `RABA_DEMO_ASSET` | Hosted demo asset, `TUSD` in the live demo, `cWBTC` for the faucet token fallback |
| `RABA_ASSET_SYMBOL`, `RABA_ASSET_NOTE` | What amounts are really paid in, shown on `/info` and `/health` |
| `RABA_ASSET_TYPE_SCRIPT_JSON` | Asset type script as one JSON object with `code_hash`, `hash_type`, `args` |
| `RABA_ASSET_CODE_HASH`, `RABA_ASSET_HASH_TYPE`, `RABA_ASSET_ARGS` | The same type script in three parts |
| `RUSD_TYPE_SCRIPT_JSON`, `RUSD_CODE_HASH`, `RUSD_HASH_TYPE`, `RUSD_ARGS` | Older RUSD names, still accepted as a fallback |
| `FIBER_PAYMENT_TIMEOUT_MS` | How long to wait for a payment to finish, default 60000 |
| `FIBER_POLL_INTERVAL_MS` | How often to check a payment, default 1000 |
| `RABA_RAIL` | Leave unset for Fiber. `fake` only for a local demo |

The asset type script is config, not code, because the testnet token can
be redeployed. In the hosted demo the bootstrap derives the TUSD type
script from the payer key and mints if needed, so nothing is set by hand.
No secret, private key or API key lives in this repo. The fnn node holds
its own keys and this service only talks to its local RPC.

## The rules, in plain words

- A group holds 1 to 100 people. Each person has a name, a payee label, a
  Fiber node pubkey and/or a CKB testnet address (an invoice string can be
  stored too), and an amount per period. No duplicates, no zero amounts.
- Payday repeats every period, from 60 seconds to 366 days, starting at
  the first payday time. The runner tip is 0 to 10 in the group asset, TUSD in the live demo.
- Auto-run checks due groups every minute and runs them, tip to the Raba service runner. Anyone can also run payday manually once a period is due, named by wallet address
  string, and earns the tip. Each person is paid exactly once per period,
  in the order they are stored. Missed periods are paid oldest first, one
  period per run call.
- The period counter advances and is saved before any payment is
  attempted, so a second run for the same period is refused with a plain
  reason. A per group queue in the process also stops concurrent runs and
  claims from overlapping, so a double click cannot pay twice.
- If paying one person fails, that share is held for that person to claim
  later. Everyone else is still paid. Only that person can claim it.
- If the runner tip fails after people are paid, the tip is held for the
  runner to claim. People are never paid twice to fix a tip.
- Money owed for a started period cannot be withdrawn. Owed is unpaid
  started periods times (period total plus tip), plus everything held.
  Free is balance minus owed, floor zero. Runway is free divided by
  (period total plus tip), and zero after the group is closed. Only free
  balance can be withdrawn, and only by the employer.
- A run is refused, without using up the period, when the group does not
  hold enough to pay the period and tip in full. Fund the group, then run
  again.
- People can be added, changed or removed only when no started period is
  unpaid, and not after close. The last person cannot be removed.
- Closing a group stops future periods. Started paydays still run.
- Employer handover is two steps: the current employer starts it, the new
  employer accepts it, and the current employer can cancel before accept.
- Anyone can fund a group. Every payment gets a payslip: group, period,
  person, amount, status paid or held or claimed, payment hash when
  available, timestamp, runner. Every run records runner, period, paid
  count, held count and tip, so a proof page can mark each runner as ours
  (the employer or a payee) or outside.

## HTTP API

JSON in, JSON out. Amounts are integer base units as strings, for example
`"amountBaseUnits": "100000000"` for 1 unit of the group asset. Where a
field is named `amount`, `amountPerPerson` or `runnerTip`, the older
`RUSD` named form is also accepted as a decimal string, for example
`"amountRUSD": "1.5"`, because amounts were built for RUSD first.
Responses carry both the base units string and a decimal string for main
totals.
Errors are `{ "error": "plain words" }` with status 400, 403, 404 or 409.

Employer only actions take the employer address from the
`x-employer-address` header or the `employer` body field.

| Method and path | Who | Body | Returns |
| --- | --- | --- | --- |
| `GET /health` | anyone | | `{ ok: true }` |
| `POST /groups` | employer | `name`, `employer`, `people[]` (`name`, `payeeLabel`, `payeeNodePubkey`, `ckbAddress`, `invoice`, `amountBaseUnits`), `amountPerPersonBaseUnits` as a shared default, `periodSeconds`, `firstPaydayAt` (epoch ms or ISO), `runnerTipBaseUnits` | 201 group |
| `GET /groups` | anyone | | list of groups with owed periods, free balance covers, auto-run |
| `GET /groups/:id` | anyone | | one group with owed periods, free balance covers, auto-run, next payday |
| `POST /groups/:id/fund` | anyone | `from`, `amountBaseUnits` | group |
| `POST /groups/:id/withdraw` | employer | `amountBaseUnits` | group |
| `POST /groups/:id/people` | employer | one person | 201 group |
| `PATCH /groups/:id/people/:personId` | employer | fields to change | group |
| `DELETE /groups/:id/people/:personId` | employer | | group |
| `POST /groups/:id/close` | employer | | group |
| `POST /groups/:id/handover/start` | employer | `newEmployer` | group |
| `POST /groups/:id/handover/cancel` | employer | | group |
| `POST /groups/:id/handover/accept` | new employer | `newEmployer` | group |
| `POST /groups/:id/run` | anyone | `runner` | manual run, run record with `ours` and `auto` flags, payslips, group |
| `POST /groups/:id/auto-run` | employer, signed for wallet groups | `enabled` | group with `autoRun` on or off |
| `POST /groups/:id/claim` | the person or runner owed | `payslipId`, `claimant`, optional `nodePubkey`, `ckbAddress`, `invoice` for where to send it | payslip, group |
| `GET /groups/:id/payslips` | anyone | | every payslip, tips included with `kind: "tip"` |
| `GET /groups/:id/proof` | anyone | | totals, runs with `ours`, payslips, and the full ledger of every movement |

## How payments reach Fiber

The domain talks to one small interface:
`pay({ to, amountBaseUnits, description, idempotencyKey })`, returning
`{ ok: true, paymentHash, feeBaseUnits }` or `{ ok: false, reason }`.
Two rails implement it.

`FiberRail` talks JSON-RPC to the local fnn node:

- If the person stored an invoice string, it calls `send_payment` with
  that invoice. Creating an invoice is the receiver side, so Raba pays
  invoices, it never creates them for people.
- Otherwise it calls `send_payment` as a keysend payment:
  `target_pubkey` is the person's Fiber node pubkey, `keysend` is true,
  `amount` is a hex string of base units (1 unit is `"0x5f5e100"`), and
  `udt_type_script` names the group asset token from the environment,
  TUSD in the live demo.
- A CKB address on its own cannot receive keysend, which needs a node
  pubkey. That payment fails in plain words and the share is held, ready
  to claim with a node pubkey or an invoice.
- After sending, it polls `get_payment` with the payment hash until the
  status is Success or Failed, or the timeout passes. A timeout holds the
  share rather than guessing. RPC integer fields are hex strings both
  ways, including the fee.
- Runner tips and employer withdrawals use the same rail. A runner or
  employer string that looks like a compressed node pubkey (66 hex
  characters, `02` or `03` prefix) is paid by keysend. Anything else is
  carried as a CKB address and will be held or refused in plain words
  until a node pubkey or invoice is supplied.

`FakeRail` is deterministic and network free, for tests and the explicit
local demo only. The server entrypoint never picks it by default.

## Storage

Hosted state is persistent in Supabase Postgres through its REST API. Schema lives in `supabase/schema.sql` at the repo root, run it once per project:
the whole service state is one JSON row in the service-only
`raba_state` table, upserted on every save, flushed before the HTTP
layer answers a change and on SIGTERM. Groups, payslips, claim records
and the spent ledger survive redeploys. Without the Supabase variables
the service falls back to local SQLite through `node:sqlite`, records
as rows in `raba.db` under `RABA_DATA_DIR`, saved in one transaction
per change. The period counter save before payments uses the same path.

Wallet TUSD balance is read live from xUDT cells on CKB testnet.
Available funding is the on-chain balance minus TUSD already committed
to own groups, recorded in a spent ledger, so the same coins cannot be
counted twice. A wallet already holding a full claim on chain with no
claim record is treated as already claimed, with the 24 hour cooldown
running from first observation.

## What is proven, and what is not

Proven by the test suite (`npm test`, node:test, fake rail, injected
clock): exactly once per period, second run refused, counter advances
before payment, missed periods oldest first, held share on failure with
claim by the owner only and refusal for everyone else, owed, free and
runway maths including the zero floor, withdraw refused above free and
held money locked, schedule locked while a started period is unpaid, add,
change and remove rules including the last person, close behaviour,
two-step handover with cancel, every validation limit (0 and 101 people,
period too short and too long, tip too large, duplicate person, zero
amount), tip paid to the runner, tip failure held for the runner with no
double pay, concurrent runs and claims paying once, proof totals and ours
marking, state surviving a restart through SQLite and through the persistent Supabase store, on-chain wallet balance reads with the spent ledger refusing double counting, the Fiber rail request
shapes and polling against a fake node, and the full flow over HTTP.

Also proven live on Fiber testnet: direct and multi-hop CKB payments, a
cWBTC token channel payment, and a hosted payday paying in TUSD, first
payslip payment hash
`0xd1b5807f1c12c13ca135f633070069c7e1f271f66c2582d0eae948eeccade57d`,
with a second run for the same period refused. Not proven: RUSD
payments, because the RUSD faucet is down, and paying a person who only
has a wallet address and no Fiber node.

## Honest limits

- Not audited. This is a hackathon build on testnet.
- Own group employer and claim actions need a fresh wallet signature,
  checked against the named CKB testnet address, one use only. The demo
  group is managed by the service on loopback only. Older address based
  checks remain only inside that boundary: the
  caller states an address and the service compares strings. That is not
  proof of ownership. Signature verification is the production step, for
  employer actions, claims and runner identity alike.
- Funding credits the group balance when `fund` is called, checked
  against the wallet balance read live from chain minus amounts already
  committed to groups, with a wallet signature. In this test build the
  committed coins stay in the wallet, so a production build must settle
  funding from the wallet itself before it counts. Withdrawals, paydays, tips and claims do go through the rail and
  only move the balance when the rail says the payment succeeded.
- Amounts, addresses, payslips and the ledger are public to anyone who can
  reach the API. There is no privacy layer.
- One process holds the per group queues. Run one instance of this
  service against one database. The saved period counter still protects a
  period across restarts.
- If the process dies in the middle of a run, the period is already used
  and the run record may be missing, but every unpaid share was written
  as a held payslip before payments started, so each person can still
  claim exactly their share and the employer cannot withdraw it.
