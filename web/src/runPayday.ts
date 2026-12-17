import { api, type Group, type Payslip, type RunResult } from "./api";

/*
  Run payday without trusting one long request to finish.

  A real run can take a while on the small hosted service, and the
  reply can be lost or delayed after everyone is already paid. The
  page used to sit on "Running payday..." with paid receipts below
  and Due now still showing. So: start the run, and at the same
  time poll the group. Whichever proves the payday first wins:
  the run reply, or fresh receipts for the new payday with nobody
  still settling. Every poll is handed to the page so the
  countdown and receipts refresh while it runs. If neither proves
  it in time, say so plainly and clear the button; nobody is paid
  twice either way.
*/

export interface GroupDetail {
  group: Group;
  payslips: Payslip[];
}

const POLL_MS = 1_500;
const TIMEOUT_MS = 75_000;

export async function runPaydayAndWait(
  group: Group,
  runnerAddress: string,
  onUpdate?: (detail: GroupDetail) => void,
): Promise<RunResult> {
  const beforeProcessed = group.processedPeriods;
  const peopleCount = group.people.filter((p) => p.active).length;

  let settled = false;
  let resolveDone!: (r: RunResult) => void;
  let rejectDone!: (e: Error) => void;
  const done = new Promise<RunResult>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const finish = (r: RunResult) => {
    if (!settled) {
      settled = true;
      resolveDone(r);
    }
  };
  const fail = (e: Error) => {
    if (!settled) {
      settled = true;
      rejectDone(e);
    }
  };

  // The run itself. A refusal is a normal answer. A lost reply is
  // not proof of failure, so only fail from here if polling also
  // cannot prove the payday before the timeout.
  void api
    .runPayday(group.id, runnerAddress)
    .then((result) => {
      if (result.ok) finish(result);
      else {
        // Refused, for example already paid. Still give polling a
        // brief chance to show fresh receipts before reporting it.
        setTimeout(() => finish(result), 3_000);
      }
    })
    .catch(() => undefined);

  const deadline = Date.now() + TIMEOUT_MS;
  void (async () => {
    while (!settled && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (settled) return;
      try {
        const detail = await api.getGroup(group.id);
        onUpdate?.(detail);
        const fresh = detail.payslips.filter(
          (s) => s.kind === "person" && s.periodIndex === beforeProcessed + 1,
        );
        const allSettled =
          fresh.length >= peopleCount && fresh.every((s) => !s.settling);
        if (detail.group.processedPeriods > beforeProcessed && allSettled) {
          const tip = detail.payslips.find(
            (s) => s.kind === "tip" && s.periodIndex === beforeProcessed + 1,
          );
          finish({
            ok: true,
            reason: null,
            payslips: fresh,
            tipCents: tip?.amountCents ?? group.runnerTipCents,
            nextPaydayAt: detail.group.nextPaydayAt,
          });
          return;
        }
      } catch {
        // A failed poll proves nothing. Keep polling until timeout.
      }
    }
    fail(
      new Error(
        "Payday is taking longer than usual. Check the receipts below before pressing again. Nobody is paid twice.",
      ),
    );
  })();

  return done;
}

/* Refresh, but never let a slow refresh keep a button stuck. */
export async function refreshWithin(
  load: () => Promise<void>,
  ms = 8_000,
): Promise<void> {
  await Promise.race([
    load().catch(() => undefined),
    new Promise<void>((r) => setTimeout(r, ms)),
  ]);
}
