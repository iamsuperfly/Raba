// Persistence. SQLite through node:sqlite, which ships with Node 24, so
// there is no extra dependency to install or keep updated. Each record is
// stored as one row with its fields as JSON text (bigint values tagged),
// inside a single transaction per save. That is plenty for a payday group
// of at most 100 people, and it keeps saves atomic: a crash cannot leave
// half a run written.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { emptyState, normalizeStateLabels, type State } from "./types.ts";

export interface Store {
  load(): State;
  save(state: State): void;
  // Best effort: resolves even when the write failed and a retry is
  // queued, so a storage outage can never crash or hang the service.
  // force makes one attempt now even inside a retry backoff window.
  flush(force?: boolean): Promise<void>;
}

function stringify(value: unknown): string {
  return JSON.stringify(value, (_key, val) =>
    typeof val === "bigint" ? { __bigint: val.toString() } : val,
  );
}

function parse<T>(text: string): T {
  return JSON.parse(text, (_key, val) =>
    val !== null &&
    typeof val === "object" &&
    "__bigint" in val &&
    Object.keys(val).length === 1
      ? BigInt((val as { __bigint: string }).__bigint)
      : val,
  ) as T;
}

export class MemoryStore implements Store {
  private snapshot: string | undefined;
  load(): State {
    return normalizeStateLabels(this.snapshot ? parse<State>(this.snapshot) : emptyState());
  }
  save(state: State): void {
    this.snapshot = stringify(state);
  }
  async flush(): Promise<void> {}
  // Test helper: read what was last saved, exactly as a restart would.
  peek(): State {
    return this.load();
  }
}

export class SqliteStore implements Store {
  private db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(join(dataDir, "raba.db"));
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, group_id TEXT, data TEXT NOT NULL, PRIMARY KEY (kind, id))",
    );
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS records_group ON records (kind, group_id)",
    );
  }

  load(): State {
    const state = emptyState();
    const rows = this.db
      .prepare("SELECT kind, data FROM records")
      .all() as unknown as { kind: string; data: string }[];
    for (const row of rows) {
      if (row.kind === "group") state.groups.push(parse(row.data));
      else if (row.kind === "payslip") state.payslips.push(parse(row.data));
      else if (row.kind === "run") state.runs.push(parse(row.data));
      else if (row.kind === "ledger") state.ledger.push(parse(row.data));
      else if (row.kind === "wallet") state.wallets.push(parse(row.data));
      else if (row.kind === "signature") state.usedSignatures.push(parse(row.data));
    }
    // Keep stored order stable across restarts.
    state.payslips.sort((a, b) => a.timestamp - b.timestamp);
    state.runs.sort((a, b) => a.timestamp - b.timestamp || a.period - b.period);
    state.ledger.sort((a, b) => a.timestamp - b.timestamp);
    state.groups.sort((a, b) => a.createdAt - b.createdAt);
    return normalizeStateLabels(state);
  }

  save(state: State): void {
    const insert = this.db.prepare(
      "INSERT INTO records (kind, id, group_id, data) VALUES (?, ?, ?, ?)",
    );
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM records");
      for (const group of state.groups) {
        insert.run("group", group.id, group.id, stringify(group));
      }
      for (const slip of state.payslips) {
        insert.run("payslip", slip.id, slip.groupId, stringify(slip));
      }
      for (const run of state.runs) {
        insert.run("run", run.id, run.groupId, stringify(run));
      }
      for (const entry of state.ledger) {
        insert.run("ledger", entry.id, entry.groupId, stringify(entry));
      }
      for (const wallet of state.wallets ?? []) {
        insert.run("wallet", wallet.address, null, stringify(wallet));
      }
      for (const signature of state.usedSignatures ?? []) {
        insert.run("signature", signature, null, stringify(signature));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async flush(): Promise<void> {}

  close(): void {
    this.db.close();
  }
}

export function dataDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.RABA_DATA_DIR && env.RABA_DATA_DIR.trim() !== ""
    ? env.RABA_DATA_DIR
    : join(process.cwd(), "data");
}

// Durable hosted state in Supabase Postgres through its REST API.
// The whole service state is one JSON row (id "main") in raba_state,
// upserted on every save. Saves queue in order and keep only the
// latest snapshot waiting, so a burst of saves becomes one write.
//
// A failed write must never take the service down. On 17 Dec 2026 a
// Supabase fetch died mid write (socket closed by the other side),
// the rejection escaped unhandled, and the whole process exited.
// Now every write attempt is caught: the latest state stays pending,
// a retry runs with backoff, and flush resolves either way. Health
// and reads never wait on this. The service role key arrives through
// the environment only and never enters the repo or logs.
export interface SupabaseStoreOptions {
  // First retry delay after a failed write. Doubles each failure,
  // capped at 30 seconds. Small values are for tests.
  retryBaseMs?: number;
  // One write attempt gives up after this long and retries later,
  // instead of hanging a reply or a health check.
  fetchTimeoutMs?: number;
  log?: (message: string) => void;
}

export class SupabaseStore implements Store {
  private snapshot: State;
  private queue: Promise<void> = Promise.resolve();
  private pending: string | undefined;
  private pendingState: State | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryAt = 0;
  private failures = 0;
  private writing = false;

  private url: string;
  private serviceRoleKey: string;
  private fetchImpl: typeof fetch;
  private retryBaseMs: number;
  private fetchTimeoutMs: number;
  private log: (message: string) => void;

  private constructor(
    url: string,
    serviceRoleKey: string,
    initial: State,
    fetchImpl: typeof fetch = fetch,
    options: SupabaseStoreOptions = {},
  ) {
    this.url = url;
    this.serviceRoleKey = serviceRoleKey;
    this.fetchImpl = fetchImpl;
    this.snapshot = initial;
    this.retryBaseMs = options.retryBaseMs ?? 1_000;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? 8_000;
    this.log = options.log ?? ((message) => console.log(message));
  }

  static async create(
    url: string,
    serviceRoleKey: string,
    fetchImpl: typeof fetch = fetch,
    options: SupabaseStoreOptions = {},
  ): Promise<SupabaseStore> {
    const base = url.replace(/\/$/, "");
    const timeoutMs = options.fetchTimeoutMs ?? 8_000;
    const log = options.log ?? ((message: string) => console.log(message));
    // Loading must not start from an empty state when Supabase is
    // briefly unreachable: saving that empty state would erase real
    // groups. Retry a few times with a timeout, then fail the boot
    // so the host restarts clean instead of running on wrong state.
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetchImpl(
          `${base}/rest/v1/raba_state?id=eq.main&select=state`,
          {
            headers: {
              apikey: serviceRoleKey,
              authorization: `Bearer ${serviceRoleKey}`,
            },
            signal: AbortSignal.timeout(timeoutMs),
          },
        );
        if (!response.ok) {
          throw new Error(
            `Persistent state could not be loaded from Supabase (HTTP ${response.status}).`,
          );
        }
        const rows = (await response.json()) as { state: unknown }[];
        const initial =
          rows.length > 0 ? parse<State>(JSON.stringify(rows[0]?.state)) : emptyState();
        normalizeStateLabels(initial);
        const store = new SupabaseStore(base, serviceRoleKey, initial, fetchImpl, options);
        if (rows.length === 0) {
          store.save(initial);
          await store.flush(true);
        }
        return store;
      } catch (error) {
        lastError = error;
        log(
          `Saved state could not be loaded yet (try ${attempt + 1} of 3): ${error instanceof Error ? error.message : "unknown error"}`,
        );
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 1_000 * (attempt + 1)));
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Persistent state could not be loaded from Supabase.");
  }

  load(): State {
    return normalizeStateLabels(parse<State>(stringify(this.snapshot)));
  }

  save(state: State): void {
    // Coalesce bursts: keep only the latest state reference and
    // serialise once after a short quiet window, instead of
    // stringifying and upserting the whole state on every save.
    // flush() forces it now, unless a retry backoff is running.
    this.snapshot = state;
    this.pendingState = state;
    if (this.timer || this.retryTimer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.startDrain();
    }, 250);
    this.timer.unref?.();
  }

  private startDrain(): void {
    if (this.writing) return;
    if (this.pendingState !== undefined) {
      this.pending = stringify(this.pendingState);
      this.pendingState = undefined;
    }
    if (this.pending !== undefined) {
      this.writing = true;
      // drain catches every failure itself, so this promise never
      // rejects and can never crash the process unhandled.
      this.queue = this.drain();
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer) return;
    const delay = Math.min(this.retryBaseMs * 2 ** Math.min(this.failures - 1, 5), 30_000);
    this.retryAt = Date.now() + delay;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.retryAt = 0;
      this.startDrain();
    }, delay);
    this.retryTimer.unref?.();
  }

  private async drain(): Promise<void> {
    try {
      while (this.pending !== undefined || this.pendingState !== undefined) {
        if (this.pending === undefined && this.pendingState !== undefined) {
          this.pending = stringify(this.pendingState);
          this.pendingState = undefined;
        }
        const text = this.pending as string;
        this.pending = undefined;
        try {
          const response = await this.fetchImpl(
            `${this.url}/rest/v1/raba_state`,
            {
              method: "POST",
              headers: {
                apikey: this.serviceRoleKey,
                authorization: `Bearer ${this.serviceRoleKey}`,
                "content-type": "application/json",
                prefer: "resolution=merge-duplicates,return=minimal",
              },
              body: JSON.stringify([
                { id: "main", state: JSON.parse(text), updated_at: new Date().toISOString() },
              ]),
              signal: AbortSignal.timeout(this.fetchTimeoutMs),
            },
          );
          if (!response.ok) {
            throw new Error(
              `Persistent state could not be saved to Supabase (HTTP ${response.status}).`,
            );
          }
          this.failures = 0;
        } catch (error) {
          // Keep the latest state pending and retry with backoff.
          // A newer save that landed during the attempt wins.
          this.failures += 1;
          if (this.pending === undefined && this.pendingState === undefined) {
            this.pending = text;
          }
          this.log(
            `Saving state failed, will retry: ${error instanceof Error ? error.message : "unknown error"}`,
          );
          this.scheduleRetry();
          return;
        }
      }
    } catch (error) {
      // Serialising or anything unexpected: log, keep pending, retry.
      this.failures += 1;
      this.log(
        `Saving state failed, will retry: ${error instanceof Error ? error.message : "unknown error"}`,
      );
      this.scheduleRetry();
    } finally {
      this.writing = false;
    }
  }

  async flush(force = false): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.retryTimer) {
      if (!force) {
        // Inside a backoff window. The retry timer owns the pending
        // latest state; do not hammer storage on every request.
        return;
      }
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.retryAt = 0;
    }
    this.startDrain();
    await this.queue.catch(() => undefined);
    if (
      (this.pending !== undefined || this.pendingState !== undefined) &&
      !this.retryTimer
    ) {
      this.startDrain();
      await this.queue.catch(() => undefined);
    }
  }
}

export function supabaseStoreFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<SupabaseStore> | undefined {
  const url = env.RABA_SUPABASE_URL?.trim();
  const key = env.RABA_SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return undefined;
  return SupabaseStore.create(url, key);
}
