// Persistence. SQLite through node:sqlite, which ships with Node 24, so
// there is no extra dependency to install or keep updated. Each record is
// stored as one row with its fields as JSON text (bigint values tagged),
// inside a single transaction per save. That is plenty for a payday group
// of at most 100 people, and it keeps saves atomic: a crash cannot leave
// half a run written.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { emptyState, type State } from "./types.ts";

export interface Store {
  load(): State;
  save(state: State): void;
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
    return this.snapshot ? parse<State>(this.snapshot) : emptyState();
  }
  save(state: State): void {
    this.snapshot = stringify(state);
  }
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
    return state;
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

  close(): void {
    this.db.close();
  }
}

export function dataDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.RABA_DATA_DIR && env.RABA_DATA_DIR.trim() !== ""
    ? env.RABA_DATA_DIR
    : join(process.cwd(), "data");
}
