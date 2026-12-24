import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

// Operator only. Acknowledgement never resolves an action or publishes dialogue.
export function inbox(db: DatabaseSync, through = Number.MAX_SAFE_INTEGER) {
  const head = db
    .prepare(
      "SELECT scope,reviewed FROM npc_memory CROSS JOIN input_cursor ORDER BY npc_memory.rowid LIMIT 1",
    )
    .get()!;
  const rows = db
    .prepare(
      `SELECT i.seq,json_extract(i.input,'$.op') AS kind,
 json_extract(i.input,'$.line') AS line,i.outcome,j.revision,
 CASE WHEN json_extract(i.input,'$.op')='say' THEN json_extract(j.receipt,'$.result.perception[0].text') END AS reply
 FROM interaction i LEFT JOIN journal j ON j.request_id=i.id
 WHERE i.seq>? AND i.seq<=? AND json_extract(i.input,'$.op') IN ('say','act')
 ORDER BY i.seq LIMIT 32`,
    )
    .all(Number(head.reviewed), through);
  const last = rows.at(-1);
  const token = last
    ? String(last.seq) +
      "-" +
      createHash("sha256")
        .update(JSON.stringify([head, rows]))
        .digest("hex")
    : null;
  return { rows, token };
}
export function acknowledge(db: DatabaseSync, token: string) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const end = Number(token.split("-")[0]);
    if (!Number.isSafeInteger(end) || end < 1 || inbox(db, end).token !== token)
      throw Error("invalid review");
    db.prepare("UPDATE input_cursor SET reviewed=?").run(end);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
