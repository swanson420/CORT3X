// F2: each tampering case from docs/BUILD_SPEC.md must fail verification.

import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseSync } from "node:sqlite";
import { AccountabilityModule } from "../../src/accountability/AccountabilityModule.js";

const KEY = "3ababc623cf6dc4d7bce7d154ccb0d4141e69e3c90e04a1104c9540ebba4f34a";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tamper-"));
let n = 0;

const closing = {
  sessionOutcome: "COMPLETED" as const,
  usabilityRating: "USABLE" as const,
  faultAttribution: "UNDETERMINED" as const,
  attributionReason: "done",
};
const action = (sessionId: string, i: number) => ({
  sessionId,
  initiatorRole: "AI_AGENT" as const,
  actionName: `step_${i}`,
  alignmentState: "ALIGNED" as const,
  inputPayload: { i },
  outputPayload: {},
  actionNotes: `note ${i}`,
});

/** A fresh log with two sessions and three actions, plus its exported head. */
function seeded() {
  const dbPath = path.join(dir, `${n++}.db`);
  const mod = new AccountabilityModule({ dbPath, encryptionKeyHex: KEY });
  const a = mod.createSession({ engineerId: "samson", moduleName: "m" });
  const b = mod.createSession({ engineerId: "samson", moduleName: "m" });
  for (let i = 0; i < 3; i++) mod.logAction(action(a, i));
  mod.updateSessionOutcome({ sessionId: b, ...closing });
  return { dbPath, mod, a, b, head: mod.exportHead() };
}

/** Edits the file the way an attacker would: outside the module. */
function tamper(dbPath: string, sql: string) {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(sql);
  db.close();
}

function check(label: string, sql: string, reason: string) {
  const { dbPath, mod, head } = seeded();
  assert.equal(mod.verifyChain({ expectedHead: head }).valid, true, `${label}: valid before`);
  tamper(dbPath, sql);
  const result = mod.verifyChain();
  assert.equal(result.valid, false, label);
  assert.equal(result.reason, reason, label);
  assert.throws(() => mod.exportHead(), /chain is invalid/, label);
  mod.close();
  console.log(`   OK - ${label}: ${reason}`);
}

console.log("1. The four cases that used to pass verification...");
check("delete newest action", "DELETE FROM actions WHERE chain_seq = 3", "head_mismatch");
check("delete every action", "DELETE FROM actions", "head_mismatch");
check("edit action_notes", "UPDATE actions SET action_notes = 'forged' WHERE chain_seq = 2", "hash_mismatch");
check("edit engineer_id", "UPDATE sessions SET engineer_id = 'someone_else'", "session_mismatch");

console.log("2. Related edits...");
check("delete a session", "DELETE FROM sessions WHERE session_outcome = 'COMPLETED'", "session_mismatch");
check("downgrade hash_version", "UPDATE actions SET hash_version = 1 WHERE chain_seq = 2", "hash_mismatch");
check("delete newest session event", "DELETE FROM session_events WHERE seq = 3", "head_mismatch");
check("delete the head", "DELETE FROM chain_head", "unsealed");
check("forge the head", "UPDATE chain_head SET action_seq = 2", "head_mismatch");

console.log("3. Writing after tampering is refused, so it cannot be papered over...");
{
  const { dbPath, mod, a } = seeded();
  tamper(dbPath, "DELETE FROM actions WHERE chain_seq = 3");
  assert.throws(() => mod.logAction(action(a, 9)), /head does not match/);
  assert.throws(() => mod.createSession({ engineerId: "x", moduleName: "m" }), /head does not match/);
  tamper(dbPath, "DELETE FROM chain_head");
  assert.throws(() => mod.logAction(action(a, 9)), /unsealed/);
  assert.throws(() => mod.sealExistingData(), /never been sealed/);
  mod.close();
}
{
  const { dbPath, mod, a } = seeded();
  tamper(dbPath, "UPDATE sessions SET engineer_id = 'someone_else'");
  assert.throws(() => mod.updateSessionOutcome({ sessionId: a, ...closing }), /does not match the audit log/);
  mod.close();
}
console.log("   OK");

console.log("4. A full wipe or rollback needs the exported head...");
{
  const { dbPath, mod, head } = seeded();
  mod.close();
  tamper(dbPath, "DELETE FROM actions; DELETE FROM session_events; DELETE FROM sessions; DELETE FROM chain_head");
  const reopened = new AccountabilityModule({ dbPath, encryptionKeyHex: KEY });
  assert.equal(reopened.verifyChain().valid, true); // documented limit
  assert.equal(reopened.verifyChain({ expectedHead: head }).reason, "exported_head_mismatch");
  reopened.close();
}
{
  const { mod, a, head } = seeded();
  mod.logAction(action(a, 3));
  assert.equal(mod.verifyChain({ expectedHead: head }).valid, true, "an older head stays valid as the log grows");
  mod.close();
}
console.log("   OK");

console.log("5. A pre-F2 database still verifies, and is sealed only on request...");
{
  const { dbPath, mod, a } = seeded();
  // Rebuild the old on-disk format: version 1 hashes, no session chain, no head.
  const internals = mod as any;
  let prev = "GENESIS";
  for (const r of internals.db.prepare("SELECT * FROM actions ORDER BY chain_seq").all()) {
    prev = internals.computeRowHash(prev, {
      eventId: r.event_id, sessionId: r.session_id, timestampUtc: r.timestamp_utc,
      initiatorRole: r.initiator_role, actionName: r.action_name, alignmentState: r.alignment_state,
      encryptedInputPayload: r.input_payload, encryptedOutputPayload: r.output_payload,
      idempotencyKey: r.idempotency_key,
    }, 1, r.chain_seq, r.action_notes);
    internals.db.prepare("UPDATE actions SET row_hash = ? WHERE event_id = ?").run(prev, r.event_id);
  }
  mod.close();
  tamper(dbPath, "DROP TABLE session_events; DROP TABLE chain_head; ALTER TABLE actions DROP COLUMN hash_version");

  const upgraded = new AccountabilityModule({ dbPath, encryptionKeyHex: KEY });
  assert.equal(upgraded.verifyChain().reason, "unsealed");
  assert.equal(upgraded.verifyChain().rowsChecked, 3, "old rows verify");
  assert.throws(() => upgraded.logAction(action(a, 3)), /unsealed/);
  upgraded.sealExistingData();
  assert.equal(upgraded.verifyChain().valid, true);
  upgraded.logAction(action(a, 3));
  assert.equal(upgraded.verifyChain().rowsChecked, 4, "old and new rows verify together");
  tamper(dbPath, "UPDATE actions SET action_notes = 'forged' WHERE chain_seq = 1");
  assert.equal(upgraded.verifyChain().reason, "hash_mismatch", "sealed legacy notes are protected");
  upgraded.close();
}
console.log("   OK");

fs.rmSync(dir, { recursive: true, force: true });
console.log("TAMPER TEST COMPLETE - exit code 0");
