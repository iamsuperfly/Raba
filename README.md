# Raba

Built by Superfly. Code: https://github.com/iamsuperfly/Raba
Live app: https://raba-payday.vercel.app

Payday that runs itself. An employer puts a group and their amounts in once,
funds it, and payday runs automatically when it lands. Everyone is paid
together, exactly once, with a payslip to prove it. Anyone can also run
a due payday manually.

Raba is scheduled payday on Fiber testnet (CKB testnet, Aggron). The live
demo pays TUSD, Test Dollar, a self-issued test stablecoin deployed
following organiser guidance because the RUSD faucet is down. It is not
RUSD and not USDC. Raba is RUSD ready when the faucet returns: the asset
is config, with the same 8 decimals. Auto-pay is on by default for your
own group: the service checks due groups every few seconds and runs
payday itself, tip to the Raba auto-pay. Anyone who runs it manually
earns the tip instead, so payday never waits for the employer to be
online. The employer can pause auto-pay with a wallet signature. The
demo group is the one exception: auto-pay off for the demo, try it
yourself. It counts down 2 minutes, then waits until someone presses
Run payday. Your own group can also stop after a set number of paydays:
set Stop after when you create it, see the end date, and after the last
payday the group is Finished, auto-pay stops, manual run is refused, and
spare money left can be taken out.

## The two minute judge path

1. Open https://raba-payday.vercel.app . A live payday group is on the
   first screen, with its people,
   amounts, countdown to the next payday, auto-pay off for the demo, and
   how many future paydays the free balance covers beyond money owed or
   held. No wallet is needed to look.
2. The demo opens due and ready, no waiting. Press Run payday
   yourself: everyone is paid and payslips stamp PAID, or HELD if that
   share could not be delivered, and you earn the payday tip. Demo
   receipts show the last 5 paydays only.
3. The next countdown starts from your press. The button then reads Not
   due yet. The same period can never be paid twice, and a second run
   is refused in plain words.
4. Open the proof page. It re-checks the group: everyone paid once and in
   order, every payslip matches a payment record, every cent is accounted
   for, and a second run right now would be refused. The ledger lists every
   movement, and runners are marked ours or outside.
5. Get a test wallet in one click, or connect an existing wallet. Either
   is topped up automatically to 10001 test TUSD once a day, no button and
   no signature needed to receive. Create your own group with a short
   2 minute period, fund it, and watch it pay itself. Auto-pay is on
   for your own group.

## What is working, proven on Fiber testnet

Real payments settled on Fiber testnet on 14 Dec 2026, verified on both
sides (sender payment status Success, receiver invoice status Paid, channel
balances moved by the exact amounts):

- Direct CKB payment between two Raba nodes, 1 CKB, fee 0.
  Payment hash `0x6f1b0b93338e909f1944aa3c491a2708bb28f23406bc2257df2cebfd02c36ef2`.
  Channel funding transaction
  [0xf91ee1df](https://explorer.nervos.org/aggron/transaction/0xf91ee1df53f2fe63a1c66f845cbf39066efd321cbe90ac7dd33cb73ddaecf1ec).
- Multi-hop CKB payment routed through the public testnet relay, 1 CKB,
  fee 0.005 CKB.
  Payment hash `0x559e391d937f3f3b365e888be97fb4caa29c1bc58a361e0b563680c142f079f8`.
- Token payment over a direct cWBTC channel, 1 cWBTC, fee 0.
  Payment hash `0xe30b0e72dbccb8dcf7c5f95000ce8d279faf301dae373b64c457dc82d51e0835`.
  Channel funding transaction
  [0x8c934c7c](https://explorer.nervos.org/aggron/transaction/0x8c934c7ce20c018e77975a6172fcc2d3a37ba4c92c47a5a58c2d3bf413215330).
- A payday run from the Raba service itself, paying a person by keysend over
  the token channel, 0.01 token units, fee 0, payslip recorded as paid, and
  a second run for the same period refused.
  Payment hash `0x4f6b513d297588559e4f99b81b9ee097cdb816f3556c6f6c08d1072fd9838b9b`.
- A payday run on the hosted live demo, paying in TUSD over Fiber
  testnet. First payslip payment hash
  `0xd1b5807f1c12c13ca135f633070069c7e1f271f66c2582d0eae948eeccade57d`.
  A second run for the same period was refused, so nobody was paid twice.

The Raba node address on CKB testnet is
`ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq0fqmqzj6tzdvr57uap804k2lg4w8lzg4s9yey2x`.

## What is not proven yet, stated plainly

- RUSD payments. RUSD is the dollar asset for payday amounts, and the service
  takes its type script from configuration, but the RUSD faucet is down, so
  no RUSD channel or payment is claimed. Following organiser guidance, the
  hosted demo pays TUSD, Test Dollar, a self-issued xUDT test stablecoin
  with the same 8 decimals, deployed on CKB testnet. It is not RUSD and not
  USDC. Raba is RUSD ready when the faucet returns: the asset is config.
- Mainnet. Everything here is testnet, with testnet funds that have no real
  value.
- Paying a person who only has a wallet address and no Fiber node, over
  Fiber. Keysend needs a node pubkey and invoice payment needs an invoice
  from the receiver. In an own wallet group, wallet payees are paid test
  TUSD on CKB testnet on chain instead, and a share that cannot be
  delivered is held for that person to collect on chain with a signature.
- Channel close and fund recovery, long-running stability, and concurrent
  payments at scale.
- Actions that move money are wallet signed and checked by the service.
  A test wallet is generated in the browser and stored in that browser
  only, with no key shown, downloaded, exported or recovered anywhere in
  the app. It signs its own actions in the browser. Test wallets and
  connected wallets are topped up automatically to 10001 test TUSD once
  every 24 hours, on chain, sending only the difference needed to reach
  10001 available. No signature is needed to receive test money. The
  wallet balance shown is read live from chain, minus TUSD already
  committed to own groups, so the same coins cannot be counted twice and
  a redeploy cannot erase a top-up. In this test build the committed
  coins stay in the wallet. A production build must settle funding from
  the wallet itself.
- Not audited. Amounts, addresses, payslips and the ledger are public to
  anyone who can reach the service.

## How it works

- `service/` is the payday rules engine and HTTP API. It enforces exactly
  once per period, missed periods oldest first, held shares, owed money that
  the employer cannot withdraw, free balance withdrawal only, people changes
  only between paydays, close with started paydays still running, and
  two-step employer handover, and the auto-pay runner that checks due
  groups every few seconds. It pays through a local Fiber node (fnn)
  JSON-RPC endpoint. Tests cover the rules, including auto-pay, the
  manual demo, auto top-up, demo history pruning, storage failures
  and concurrent runs.
- `web/` is the app: home with the live group, create group, group page with
  employer panel with auto-pay toggle and payslips, My Groups with
  countdowns, auto-pay state, owed periods and free balance covers,
  proof page, docs. Get test wallet is the primary one-click route.
  Connect existing wallet is the secondary route: JoyID Passkey first,
  MetaMask second and SubWallet when CCC offers it, on CKB testnet. The
  demo payday needs no wallet and stands alone. Every page is readable
  with no wallet. If the service is unreachable the app shows clearly
  labelled demo data, never presented as live.

Fiber is used for the payments themselves: channels are opened on CKB
testnet, payday payments move off chain through those channels instantly and
at near zero fee, and each payment hash is recorded on the payslip. Repeated
small payments to the same people on a schedule is exactly what payment
channels are for: open once, pay every period.

## Run it locally

Service (Node 24):

```sh
cd service
npm install
npm test
npm start
```

By default the service talks to a Fiber node at `http://127.0.0.1:8227`.
The asset is config, see `service/.env.example` for names. Amounts were
built for RUSD, and the older RUSD type script names still work as a
fallback. In the hosted demo there is no type script to set by hand: the
bootstrap derives the TUSD type script from the payer key, mints TUSD if
the payer is low, and whitelists it on both nodes. Set
`RABA_DEMO_ASSET=cWBTC` to fall back to the cWBTC faucet token instead.
For a local demo with no node, set `RABA_RAIL=fake` on purpose, payments
then succeed on a test rail that sends nothing real, and the log says so
plainly. Set `RABA_TREASURY=fake` as well for local auto top-up balances
with no testnet key.

Web:

```sh
cd web
npm install
npm run dev
```

The app talks to the service at `VITE_RABA_API_URL`, default
`http://127.0.0.1:8787`.

## Hosted demo

The live app at https://raba-payday.vercel.app is a static site on
Vercel: plain built files, no serverless functions, so it uses no
Vercel server CPU. It calls the Raba service at
https://sunny-elm-18c53061.tunnl.gg . That fixed address reaches the
Raba service running under a supervisor on the build machine: the
service itself, plus a payer Fiber node and a receiver (demo crew)
Fiber node beside it. A watchdog checks the service and the fixed
address every 15 minutes and restarts the set after a machine
replacement, so the same address returns. The tunnel reconnects
periodically, about every 24 hours or after idle time, and the
supervisor reconnects it at the same address, waiting at least
5 minutes between retries after repeated immediate closes so fast
retries never trigger a temporary tunnel block. On 18 Dec 2026 fast retries tripped that block once; slow
retries are now the rule. Browser calls use an emergency address with
skip headers because the fixed tunnel redirects browser preflight
checks. A watchdog checks every 15 minutes and updates the emergency
address when it rotates, so the demo stays reachable in every browser.
The earlier free
hosted service was suspended when its shared free hours ran out, so
it is not the live route. `render.yaml` and the root `Dockerfile`
remain an alternate deploy option only.

The hosted demo pays TUSD, Test Dollar, on Fiber testnet, for real,
over a real channel between the two nodes. TUSD is a self-issued
xUDT test stablecoin deployed on CKB testnet following organiser
guidance because the RUSD faucet is down. It is not RUSD and not
USDC, and nothing claims it is. Raba is RUSD ready when the faucet
returns. The service says so plainly at `GET /info`, with the asset
symbol and note, and `GET /health` reports the same symbol plus the
bootstrap state. `RABA_DEMO_ASSET=cWBTC` falls back to the cWBTC
faucet token.

On every cold boot the bootstrap, in the background while health
already answers:

1. Writes the two node keys from environment variables
   (`RABA_PAYER_CKB_KEY`, `RABA_RECEIVER_CKB_KEY`, plus
   `FIBER_SECRET_KEY_PASSWORD`), mode 600, inside the container only.
   No key is in the repo or the image, and the service process never
   receives them.
2. Starts both fnn v0.10.1 nodes (binary downloaded in the image
   build from the official release, checked by sha256) with RPC and
   P2P on 127.0.0.1 only, CKB RPC at the public testnet endpoint,
   and TUSD added to the UDT whitelist beside RUSD. The TUSD type
   script args derive from the payer lock script hash, so the token
   is the same on every cold boot with the same payer key.
3. Checks balances and requests CKB from the testnet faucet only if
   low, 10,000 CKB per node. If the payer holds less than one
   channel of TUSD, it mints Test Dollar to itself, following the
   Nervos create-token xUDT setup. Test money supply is unlimited.
4. Connects the two nodes and opens a 10,000 TUSD channel from
   payer to receiver when the demo group needs more cover than the
   channel holds, then waits for ChannelReady.
5. Keeps the demo crew group funded through the service API: four
   people at 1.20, 0.95, 0.80 and 0.55, a 0.05 payday tip, a
   2 minute countdown with auto-pay off, funded for 1,001 paydays
   (3,553.55), which the 10,000 TUSD channel can always pay. Every
   person pays to the demo crew node, so keysend settles for real
   when someone presses Run payday. The demo used to pay itself
   every 5 seconds, about 17,000 paydays a day, which starved the
   small hosted instance until health checks timed out. The
   bootstrap rechecks every 5 minutes once ready, lightly when the
   demo is healthy, and stays ready through a routine recheck, so
   auto-pay never pauses for it; only a real node or channel failure drops
   health back to bootstrapping. On each recheck: it tops the group back up to 1,000 paydays of runway
   before it drops below 800, opening a fresh channel first when
   the old one cannot cover the top-up, and it closes and reseeds a
   stale group, or an old demo group found holding far more than
   the target, so the demo balance always reads sane. Demo history is kept
   bounded: the last 50 payslips and 10 runs in full, older demo
   paydays totalled into single ledger lines so proof totals still
   add up, and the UI shows the last 5 demo paydays only. User
   groups are never pruned. A visitor finds the demo due and ready
   to run, or counting down to the next due time after a run.
   However long it waits, only one demo payday is ever due.

After a restart, funding checks and opening the channel can take a
few minutes, and `/health` says bootstrapping until it is ready. The
site shows the demo getting ready during that window and refuses a
manual run until payments can land, so nobody is left waiting on a
half ready demo. Service state itself is
persistent: groups, payslips, top-up records and the spent ledger live
in a service-only Supabase table (`raba_state`) when
`RABA_SUPABASE_URL` and `RABA_SUPABASE_SERVICE_ROLE_KEY` are set on the
host, so redeploys do not erase them. The demo group is seeded only
when absent.
Testnet funds locked in a channel from a wiped boot cannot be
recovered without its state, the faucets refill the demo. That is
fine for testnet, and it is the main limit of this demo setup.

Persistent state setup: run `supabase/schema.sql` once in the Supabase
SQL editor (or the management API) for the project that will hold Raba
state. It creates the service-only `raba_state` table with row level
security on, no policies, and no anon or authenticated grants. Then set
`RABA_SUPABASE_URL` and `RABA_SUPABASE_SERVICE_ROLE_KEY` on the host
only. The service saves its API data there on every change. A failed
save is logged and retried with backoff, keeping the latest state
pending, and never crashes or hangs the service: health and reads
answer without waiting on storage. Wallet TUSD balance is not stored there as
truth, it is read live from CKB testnet on every wallet request.

To deploy the live shape: run the service and both Fiber nodes under
a supervisor on one machine, set the secret environment variables
named above on that machine only, and publish the service port at a
fixed tunnel address. Add a watchdog that restarts the whole set when
health fails or the machine is replaced, so the same address returns.
The TUSD type script is derived at boot, so it never needs to be
configured by hand. The web app deploys as static files on Vercel
from `vercel.json`, pointing at the fixed service address, with no
serverless functions and no Vercel server CPU. `render.yaml` is kept
only as an alternate container deploy option, not the live route.

## Rules in plain words

- 1 to 100 people per group, your own period from 60 seconds to 366 days,
  payday tip 0 to 10 in the group asset: TUSD in the live demo, RUSD when
  it returns. The demo counts down 2 minutes with auto-pay off.
- Payday runs automatically by default on your own group, checked every
  few seconds, tip to the Raba auto-pay. Anyone can also run a due
  payday manually and earn the tip. Employer can pause auto-pay with a
  signature. Each person is paid exactly once per period, everyone
  together in one transaction.
  Missed periods are paid oldest first. The demo never piles up more
  than one due payday, and its next countdown starts when it is run.
- A failed share is held for that person only to collect. Everyone else is
  still paid.
- Owed money for a started period cannot be withdrawn. Only free balance
  can.
- People can be added, changed or removed only when no started period is
  unpaid. Closing a group stops future periods, started paydays still run.
- Employer handover takes two steps: start, then accept.
