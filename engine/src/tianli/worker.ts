import { enabled } from "./construction.ts";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { applyDecision, exportBatch, tx, type Batch } from "./batch.ts";

// Each game has its own database. A batch can be viewed many times, but only
// the winner of the transaction may start an executor. Never hold it over I/O.
export const TTL = 120_000;
export const HEARTBEAT_MS = TTL / 3;
export type Ticket = { batch: Batch; attempt: string };
export function claim(db: DatabaseSync, clock = Date.now) {
  return tx(db, () => {
    const now = clock();
    const row = db.prepare("SELECT * FROM tianli_worker").get();
    if (row?.paused) return "paused" as const;
    if (row?.attempt && Number(row.deadline) > now) return "busy" as const;
    const open = db
      .prepare("SELECT id,lease_until FROM tianli_batch WHERE status='open'")
      .get();
    if (open && Number(open.lease_until) >= now && open.id !== row?.batch)
      return "manual" as const;
    // Pending-only items and unconsumed frontiers can stay open indefinitely.
    // Revisit them manually or after fresh input, never poll them into a hot loop.
    if (
      !open &&
      !row?.attempt &&
      row?.last != null &&
      !(
        enabled() &&
        db
          .prepare(
            "select 1 from tianli_frontier where status='fired' and kind='desk' limit 1",
          )
          .get()
      ) &&
      !db
        .prepare(
          `SELECT 1 FROM interaction WHERE seq>(SELECT reviewed FROM input_cursor) AND json_extract(input,'$.op') IN ('say','act')
 UNION ALL SELECT 1 FROM npc_evidence e JOIN npc_memory m USING(scope) WHERE e.seq>m.cursor
 UNION ALL SELECT 1 FROM tianli_frontier WHERE status='fired' AND revision>? LIMIT 1`,
        )
        .get(Number(row.last))
    )
      return "idle" as const;
    const batch = exportBatch(db, now);
    if (!batch) return "idle" as const;
    const attempt = randomUUID();
    db.prepare("UPDATE tianli_worker SET batch=?,attempt=?,deadline=?").run(
      batch.batch,
      attempt,
      now + TTL,
    );
    return { batch, attempt };
  });
}
export function renew(db: DatabaseSync, t: Ticket, clock = Date.now) {
  return tx(db, () => {
    const now = clock();
    const result = db
      .prepare(
        `UPDATE tianli_worker SET deadline=? WHERE batch=? AND attempt=? AND deadline>? AND paused=0 AND EXISTS(SELECT 1 FROM tianli_batch WHERE id=? AND status='open' AND lease_until>=?)`,
      )
      .run(now + TTL, t.batch.batch, t.attempt, now, t.batch.batch, now);
    if (!result.changes) throw Error("lost execution");
    db.prepare(
      "UPDATE tianli_batch SET lease_until=max(lease_until,?) WHERE id=?",
    ).run(now + TTL, t.batch.batch);
  });
}
export function pause(db: DatabaseSync, t: Ticket) {
  db.prepare(
    "UPDATE tianli_worker SET paused=1,deadline=0 WHERE batch=? AND attempt=?",
  ).run(t.batch.batch, t.attempt);
}
export function takeover(db: DatabaseSync) {
  tx(db, () => {
    // Retire the payload as well, so a delayed manual apply cannot reuse it.
    db.exec(`UPDATE tianli_batch SET status='stale' WHERE status='open' AND id=(SELECT batch FROM tianli_worker);
 UPDATE tianli_worker SET paused=0,attempt=NULL,batch=NULL,deadline=0,last=NULL`);
  });
}
export async function runOnce(
  db: DatabaseSync,
  execute: (input: Batch, signal: AbortSignal) => Promise<unknown>,
  timeoutMs = 90_000,
  mode: "apply" | "preview" = "apply",
  onRejected?: (error: unknown, round: number) => boolean,
) {
  const ticket = claim(db);
  if (typeof ticket === "string") return ticket;
  const control = new AbortController();
  const timer = setTimeout(() => control.abort("天理执行超时"), timeoutMs);
  const heartbeat = setInterval(() => {
    try {
      renew(db, ticket);
    } catch {
      control.abort("天理续租失败");
    }
  }, HEARTBEAT_MS);
  try {
    const aborted = new Promise<never>((_, reject) =>
      control.signal.addEventListener(
        "abort",
        () => reject(Error(String(control.signal.reason))),
        { once: true },
      ),
    );
    for (let round = 1; ; round++) {
      try {
        const result = await Promise.race([
          aborted,
          execute(structuredClone(ticket.batch), control.signal),
        ]);
        if (
          control.signal.aborted ||
          !result ||
          typeof result !== "object" ||
          !("batch" in result) ||
          result.batch !== ticket.batch.batch
        )
          throw Error("wrong execution result");
        if (mode === "preview") {
          // Validate exactly like apply, then undo the trial writes. Only release
          // the claim into the manual workflow. Revalidate when the operator applies.
          return tx(db, () => {
            db.exec("SAVEPOINT preview");
            applyDecision(db, result, undefined, ticket.attempt);
            db.exec("ROLLBACK TO preview; RELEASE preview");
            db.exec(
              "UPDATE tianli_worker SET batch=NULL,attempt=NULL,deadline=0",
            );
            return { candidate: result };
          });
        }
        return applyDecision(db, result, undefined, ticket.attempt);
      } catch (error) {
        if (
          mode !== "apply" ||
          round > 2 ||
          control.signal.aborted ||
          db.isTransaction ||
          !onRejected
        )
          throw error;
        if (!onRejected(error, round)) throw error;
        renew(db, ticket);
      }
    }
  } catch (e) {
    pause(db, ticket);
    throw e;
  } finally {
    clearInterval(heartbeat);
    clearTimeout(timer);
  }
}
