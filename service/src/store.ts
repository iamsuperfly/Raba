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
  flush(): Promise<void>;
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
// The HTTP layer flushes before answering a change, and the process
// flushes on SIGTERM, so a redeploy does not erase groups, payslips,
// refill records or the spent ledger. The service role key arrives
// through the environment only and never enters the repo or logs.
export class SupabaseStore implements Store {
  private snapshot: State;
  private queue: Promise<void> = Promise.resolve();
  private pending: string | undefined;
  private pendingState: State | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writing = false;

  private url: string;
  private serviceRoleKey: string;
  private fetchImpl: typeof fetch;

  private constructor(
    url: string,
    serviceRoleKey: string,
    initial: State,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.url = url;
    this.serviceRoleKey = serviceRoleKey;
    this.fetchImpl = fetchImpl;
    this.snapshot = initial;
  }

  static async create(
    url: string,
    serviceRoleKey: string,
    fetchImpl: typeof fetch = fetch,
  ): Promise<SupabaseStore> {
    const base = url.replace(/\/$/, "");
    const response = await fetchImpl(
      `${base}/rest/v1/raba_state?id=eq.main&select=state`,
      {
        headers: {
          apikey: serviceRoleKey,
          authorization: `Bearer ${serviceRoleKey}`,
        },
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
    const store = new SupabaseStore(base, serviceRoleKey, initial, fetchImpl);
    if (rows.length === 0) {
      store.save(initial);
      await store.flush();
    }
    return store;
  }

  load(): State {
    return normalizeStateLabels(parse<State>(stringify(this.snapshot)));
  }

  save(state: State): void {
    // Coalesce bursts: the demo saves several times per 5 second
    // payday. Keep only the latest state reference and serialise
    // once after a short quiet window, instead of stringifying and
    // upserting the whole state on every save. flush() forces it.
    this.pendingState = state;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.startDrain();
    }, 250);
    this.timer.unref?.();
  }

  private startDrain(): void {
    if (this.pendingState !== undefined) {
      this.pending = stringify(this.pendingState);
      this.pendingState = undefined;
    }
    if (!this.writing && this.pending !== undefined) {
      this.writing = true;
      this.queue = this.drain();
    }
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
          },
        );
        if (!response.ok) {
          throw new Error(
            `Persistent state could not be saved to Supabase (HTTP ${response.status}).`,
          );
        }
      }
    } finally {
      this.writing = false;
    }
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.startDrain();
    await this.queue;
    if (this.pending !== undefined || this.pendingState !== undefined) {
      this.startDrain();
      await this.queue;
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
