import { DatabaseSync } from "node:sqlite";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// First row in the chain has no predecessor to link to; this fixed,
// public constant stands in for "previous hash" at genesis. It carries no
// secret material -- the HMAC key is what makes the chain unforgeable,
// not this label.
const CHAIN_GENESIS_HASH = "GENESIS";
// Domain-separation label for HKDF, so the chain-integrity key is
// cryptographically distinct from the AES-256-GCM payload-encryption key
// even though both are derived from the same caller-supplied secret.
const CHAIN_KEY_HKDF_INFO = "accountability-module-chain-key-v1";

/** Resolves a path the way the allowedDir sandbox check needs: following
 * symlinks, not just collapsing "..". path.resolve() alone is textual --
 * a symlink sitting inside allowedDir but pointing outside it still reads
 * as "inside" to path.relative(), which is exactly the bypass red-team
 * review #3 found and reproduced. fs.realpathSync() fixes that, but
 * throws on a path that doesn't exist yet, which is the normal case for
 * a database being created for the first time -- so this resolves the
 * parent directory (which must already exist for DatabaseSync to succeed
 * anyway) and only falls back to that when the full path doesn't exist. */
function canonicalizeForSandboxCheck(resolvedPath: string): string {
  try {
    return fs.realpathSync(resolvedPath);
  } catch {
    // realpathSync failing here means one of two different things, and
    // conflating them is exactly how the first version of this fix still
    // let a dangling symlink through: either (a) resolvedPath truly
    // doesn't exist at all (the normal new-db case, safe to treat as a
    // plain path), or (b) resolvedPath itself IS a symlink whose target
    // doesn't exist yet -- a "dangling" symlink, which still needs to be
    // followed to where it POINTS, not silently accepted as a bare path.
    let isSymlink = false;
    try {
      isSymlink = fs.lstatSync(resolvedPath).isSymbolicLink();
    } catch {
      // lstat also failing means resolvedPath doesn't exist in any form,
      // not even as a symlink -- genuinely case (a), fall through below.
    }
    if (isSymlink) {
      const linkTarget = fs.readlinkSync(resolvedPath);
      const linkDir = path.dirname(resolvedPath);
      const resolvedTarget = path.isAbsolute(linkTarget) ? linkTarget : path.resolve(linkDir, linkTarget);
      // Recurse: the target a dangling symlink points to might itself not
      // exist yet, or might be another symlink.
      return canonicalizeForSandboxCheck(resolvedTarget);
    }
    const dir = path.dirname(resolvedPath);
    const canonicalDir = fs.realpathSync(dir); // let this throw if the dir itself doesn't exist -- a clear error beats a silent bypass
    return path.join(canonicalDir, path.basename(resolvedPath));
  }
}

export type SessionOutcome = "IN_PROGRESS" | "COMPLETED" | "ABANDONED" | "DRIFTED";
/** Outcomes a caller is allowed to close a session INTO. IN_PROGRESS is the
 * schema default on creation only — updateSessionOutcome() cannot be used
 * to move a session back to it. */
export type ClosingOutcome = "COMPLETED" | "ABANDONED" | "DRIFTED";
export type UsabilityRating = "USABLE" | "DEGRADED" | "UNUSABLE";
export type FaultAttribution =
  | "HUMAN_ENGINEER"
  | "AI_AGENT"
  | "SYSTEM_ENVIRONMENT"
  | "UNDETERMINED";
export type InitiatorRole = "HUMAN_ENGINEER" | "AI_AGENT" | "SYSTEM_ENVIRONMENT";
export type AlignmentState = "ALIGNED" | "OFF_TARGET" | "UNRESOLVED";

export interface CreateSessionParams {
  sessionId?: string;
  engineerId: string;
  moduleName: string;
}

export interface UpdateSessionOutcomeParams {
  sessionId: string;
  sessionOutcome: ClosingOutcome;
  usabilityRating: UsabilityRating;
  faultAttribution: FaultAttribution;
  attributionReason: string;
  driftTrigger?: string;
}

export interface LogActionParams {
  sessionId: string;
  initiatorRole: InitiatorRole;
  actionName: string;
  alignmentState: AlignmentState;
  inputPayload: Record<string, unknown>;
  outputPayload: Record<string, unknown>;
  actionNotes?: string;
  /** Optional caller-supplied dedup key. If provided, a repeat with the same
   * key throws instead of silently double-logging (flag #11). */
  idempotencyKey?: string;
}

/** What PRAGMA wal_checkpoint(TRUNCATE) actually did. It never throws on a
 * partial checkpoint -- it reports one through these columns -- so they
 * are returned rather than discarded. */
export interface CheckpointResult {
  /** 1 if the checkpoint was blocked (a reader or writer held the WAL). */
  busy: number;
  /** Frames in the WAL; -1 if the database is not in WAL mode. */
  log: number;
  /** Frames copied back into the database; -1 if not in WAL mode. */
  checkpointed: number;
  /** True only if every frame was backfilled and the WAL was truncated.
   * False when blocked, partial, or not in WAL mode (nothing checkpointed). */
  complete: boolean;
}

export interface MaintenanceResult {
  archivedCount: number;
  checkpoint: CheckpointResult;
}

/** A signed snapshot of both chain tails. Export it somewhere the process
 * writing the database cannot modify, and pass it to verifyChain() later. */
export interface ChainHead {
  actionSeq: number;
  actionHash: string;
  sessionSeq: number;
  sessionHash: string;
  signature: string;
}

export type ChainBreakReason =
  | "sequence_gap"
  | "hash_mismatch"
  | "unsealed"
  | "head_mismatch"
  | "session_mismatch"
  | "exported_head_mismatch";

export interface VerifyResult {
  valid: boolean;
  brokenAtSeq?: number;
  reason?: ChainBreakReason;
  /** Which session failed, for session_mismatch. */
  sessionId?: string;
  /** Action rows that verified. */
  rowsChecked: number;
}

interface SessionRow {
  session_id: string;
  engineer_id: string;
  module_name: string;
  created_at_utc: string;
  last_updated_at_utc: string;
  session_outcome: string;
  usability_rating: string | null;
  fault_attribution: string | null;
  attribution_reason: string | null;
  drift_trigger: string | null;
}

type SessionEventKind = "created" | "outcome" | "baseline" | "seal";

export interface AccountabilityModuleConfig {
  dbPath: string;
  /** Required. 32-byte key, hex-encoded (64 hex chars), used for
   * AES-256-GCM encryption of action payloads at rest. There is no silent
   * "no encryption" fallback — an app that claims encrypted storage must
   * actually provide a key. */
  encryptionKeyHex: string;
  /** Optional. If set, dbPath must resolve to a location inside this
   * directory, or the constructor throws (path traversal defense). */
  allowedDir?: string;
}

export class AccountabilityModule {
  private db: DatabaseSync;
  private encryptionKey: Buffer;
  private chainKey: Buffer;
  private inTransaction = false;

  constructor(config: AccountabilityModuleConfig) {
    if (!config.encryptionKeyHex || !/^[0-9a-fA-F]{64}$/.test(config.encryptionKeyHex)) {
      throw new Error(
        "AccountabilityModule requires encryptionKeyHex: a 64-char hex string " +
          "(32 raw bytes) for AES-256-GCM. Refusing to start with no key rather " +
          "than silently storing payloads in plaintext."
      );
    }
    this.encryptionKey = Buffer.from(config.encryptionKeyHex, "hex");
    // Deliberately not the same key material as encryptionKey, even
    // though both derive from the same input -- HKDF with a distinct
    // info label keeps "confidentiality" and "tamper-evidence" as
    // cryptographically separate roles. This is a minimal key-management
    // step, not the full rotation/versioning story (still open, deferred).
    this.chainKey = Buffer.from(
      crypto.hkdfSync("sha256", this.encryptionKey, Buffer.alloc(0), CHAIN_KEY_HKDF_INFO, 32)
    );

    let resolvedDbPath = path.resolve(config.dbPath);
    if (config.allowedDir) {
      let allowedRoot: string;
      try {
        allowedRoot = fs.realpathSync(path.resolve(config.allowedDir));
      } catch (err) {
        throw new Error(
          `allowedDir "${config.allowedDir}" does not exist or is not accessible: ${(err as Error).message}`
        );
      }
      let canonicalDbPath: string;
      try {
        canonicalDbPath = canonicalizeForSandboxCheck(resolvedDbPath);
      } catch (err) {
        throw new Error(
          `Cannot resolve dbPath "${config.dbPath}" to check against allowedDir: ${(err as Error).message}`
        );
      }
      const rel = path.relative(allowedRoot, canonicalDbPath);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error(
          `dbPath "${config.dbPath}" resolves outside allowedDir "${config.allowedDir}" ` +
            `(checked after symlink resolution). Refusing to open database (path traversal defense).`
        );
      }
      // Open the canonical (symlink-resolved) path, not the original --
      // otherwise a validated-safe check could still open through a
      // symlink that changes between check and open.
      resolvedDbPath = canonicalDbPath;
    }

    this.db = new DatabaseSync(resolvedDbPath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec("PRAGMA busy_timeout = 5000");
    const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
    this.db.exec(schema);
    this.withTransaction(() => {
      const columns = this.db.prepare("PRAGMA table_info(actions)").all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === "hash_version")) {
        this.db.exec("ALTER TABLE actions ADD COLUMN hash_version INTEGER NOT NULL DEFAULT 1");
      }
      // Only an empty database gets a head automatically. One that already
      // holds records needs sealExistingData(), so that removing the head
      // can never silently re-bless whatever is left.
      if (!this.readHead() && this.isEmpty()) {
        this.writeHead(this.genesisHead());
      }
    });
  }

  /** AES-256-GCM encrypt. Output format: base64(iv[12] || authTag[16] || ciphertext). */
  private encryptPayload(payload: Record<string, unknown>): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.encryptionKey, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([iv, authTag, ciphertext]).toString("base64");
  }

  /** Inverse of encryptPayload(). Throws if the auth tag doesn't verify. */
  private decryptPayload(stored: string): Record<string, unknown> {
    const raw = Buffer.from(stored, "base64");
    const iv = raw.subarray(0, 12);
    const authTag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.encryptionKey, iv);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString("utf8"));
  }

  /** Wraps fn in an immediate (write-locking) transaction so callers can
   * make multi-statement sequences atomic. Rolls back on any throw. */
  withTransaction<T>(fn: () => T): T {
    if (this.inTransaction) return fn(); // join the caller's transaction
    this.db.exec("BEGIN IMMEDIATE");
    this.inTransaction = true;
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    } finally {
      this.inTransaction = false;
    }
  }

  /** Canonical hash for one chain link. Same function used when writing
   * (logAction) and when checking (verifyChain) -- if they ever diverge,
   * every row written under the old version fails verification under the
   * new one, so this is the one place that definition lives. Fields are
   * joined with a control character (0x1F, "unit separator") that cannot
   * appear in any of these values in practice (UUIDs, ISO timestamps,
   * fixed enum strings, base64 ciphertext) -- documented rather than
   * defended against, since this isn't parsing untrusted external input. */
  private computeRowHash(prevHash: string, fields: {
    eventId: string;
    sessionId: string;
    timestampUtc: string;
    initiatorRole: string;
    actionName: string;
    alignmentState: string;
    encryptedInputPayload: string;
    encryptedOutputPayload: string;
    idempotencyKey: string | null;
  }, version: number, seq: number, actionNotes: string | null): string {
    if (version === 2) {
      // JSON encoding, because action_notes is free text and could contain
      // any separator character.
      return this.hmac(JSON.stringify([
        "action", 2, prevHash, seq, fields.eventId, fields.sessionId, fields.timestampUtc,
        fields.initiatorRole, fields.actionName, fields.alignmentState,
        fields.encryptedInputPayload, fields.encryptedOutputPayload, fields.idempotencyKey, actionNotes,
      ]));
    }
    // Version 1, kept byte-for-byte so existing rows still verify.
    const SEP = "\x1f";
    const canonical = [
      prevHash,
      fields.eventId,
      fields.sessionId,
      fields.timestampUtc,
      fields.initiatorRole,
      fields.actionName,
      fields.alignmentState,
      fields.encryptedInputPayload,
      fields.encryptedOutputPayload,
      fields.idempotencyKey ?? "",
    ].join(SEP);
    return this.hmac(canonical);
  }

  private hmac(data: string): string {
    return crypto.createHmac("sha256", this.chainKey).update(data, "utf8").digest("hex");
  }

  private sessionStateHash(row: SessionRow): string {
    // is_archived is left out on purpose: retention flips it both ways.
    return this.hmac(JSON.stringify([
      "state", row.session_id, row.engineer_id, row.module_name, row.created_at_utc,
      row.last_updated_at_utc, row.session_outcome, row.usability_rating,
      row.fault_attribution, row.attribution_reason, row.drift_trigger,
    ]));
  }

  private sessionEventHash(prevHash: string, seq: number, sessionId: string, kind: string, stateHash: string) {
    return this.hmac(JSON.stringify(["session", prevHash, seq, sessionId, kind, stateHash]));
  }

  /** Digest of the notes on version 1 rows, which their own hashes omit. */
  private legacyNotesHash(): string {
    const rows = this.db
      .prepare("SELECT event_id, action_notes FROM actions WHERE hash_version = 1 ORDER BY chain_seq, event_id")
      .all() as Array<{ event_id: string; action_notes: string | null }>;
    return this.hmac(JSON.stringify(["legacy-notes", ...rows.map((r) => [r.event_id, r.action_notes])]));
  }

  private signHead(head: Omit<ChainHead, "signature">): ChainHead {
    const { actionSeq, actionHash, sessionSeq, sessionHash } = head;
    const signature = this.hmac(JSON.stringify(["head", actionSeq, actionHash, sessionSeq, sessionHash]));
    return { actionSeq, actionHash, sessionSeq, sessionHash, signature };
  }

  private genesisHead(): ChainHead {
    return this.signHead({
      actionSeq: 0, actionHash: CHAIN_GENESIS_HASH, sessionSeq: 0, sessionHash: CHAIN_GENESIS_HASH,
    });
  }

  private isEmpty(): boolean {
    return !this.db
      .prepare(
        "SELECT 1 FROM sessions UNION ALL SELECT 1 FROM actions UNION ALL SELECT 1 FROM session_events LIMIT 1"
      )
      .get();
  }

  private readHead(): ChainHead | undefined {
    const row = this.db.prepare("SELECT * FROM chain_head WHERE id = 1").get() as
      | { action_seq: number; action_hash: string; session_seq: number; session_hash: string; signature: string }
      | undefined;
    return row && {
      actionSeq: row.action_seq, actionHash: row.action_hash,
      sessionSeq: row.session_seq, sessionHash: row.session_hash, signature: row.signature,
    };
  }

  private writeHead(head: ChainHead) {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO chain_head (id, action_seq, action_hash, session_seq, session_hash, signature) VALUES (1, ?, ?, ?, ?, ?)"
      )
      .run(head.actionSeq, head.actionHash, head.sessionSeq, head.sessionHash, head.signature);
  }

  /** True if the head is correctly signed and matches both chain tails. */
  private headMatchesTails(head: ChainHead): boolean {
    const action = this.db
      .prepare("SELECT chain_seq AS seq, row_hash FROM actions ORDER BY chain_seq DESC LIMIT 1")
      .get() as { seq: number; row_hash: string } | undefined;
    const session = this.db
      .prepare("SELECT seq, row_hash FROM session_events ORDER BY seq DESC LIMIT 1")
      .get() as { seq: number; row_hash: string } | undefined;
    return (
      head.signature === this.signHead(head).signature &&
      head.actionSeq === (action?.seq ?? 0) &&
      head.actionHash === (action?.row_hash ?? CHAIN_GENESIS_HASH) &&
      head.sessionSeq === (session?.seq ?? 0) &&
      head.sessionHash === (session?.row_hash ?? CHAIN_GENESIS_HASH)
    );
  }

  /** Every write goes through this. Appending to a truncated chain would
   * overwrite the head and hide the truncation, so refuse instead. */
  private requireIntactHead(): ChainHead {
    const head = this.readHead();
    if (!head) {
      throw new Error("Audit chain is unsealed: run sealExistingData() once before writing.");
    }
    if (!this.headMatchesTails(head)) {
      throw new Error("Audit chain head does not match the log. Refusing to write; run verifyChain().");
    }
    return head;
  }

  private appendSessionEvent(sessionId: string, kind: SessionEventKind, stateHash: string) {
    const head = this.requireIntactHead();
    const seq = head.sessionSeq + 1;
    const rowHash = this.sessionEventHash(head.sessionHash, seq, sessionId, kind, stateHash);
    this.db
      .prepare("INSERT INTO session_events (seq, session_id, kind, state_hash, row_hash) VALUES (?, ?, ?, ?, ?)")
      .run(seq, sessionId, kind, stateHash, rowHash);
    this.writeHead(this.signHead({ ...head, sessionSeq: seq, sessionHash: rowHash }));
  }

  private sessionRow(sessionId: string): SessionRow | undefined {
    return this.db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(sessionId) as SessionRow | undefined;
  }

  private sessionMatchesLog(row: SessionRow): boolean {
    const last = this.db
      .prepare("SELECT state_hash FROM session_events WHERE session_id = ? ORDER BY seq DESC LIMIT 1")
      .get(row.session_id) as { state_hash: string } | undefined;
    return last?.state_hash === this.sessionStateHash(row);
  }

  /** One-time upgrade for a database written before the head existed. It
   * trusts the current session rows and notes, so check them first. Refuses
   * if the old action chain is already broken. */
  sealExistingData(): ChainHead {
    return this.withTransaction(() => {
      const newer = this.db.prepare("SELECT 1 FROM actions WHERE hash_version != 1 LIMIT 1").get();
      const events = this.db.prepare("SELECT 1 FROM session_events LIMIT 1").get();
      if (this.readHead() || events || newer) {
        throw new Error("sealExistingData() only applies to a database that has never been sealed.");
      }
      const actions = this.verifyActions();
      if (!actions.valid) {
        throw new Error(`Cannot seal: action chain is broken (${actions.reason} at ${actions.brokenAtSeq}).`);
      }
      this.writeHead(this.signHead({
        ...this.genesisHead(), actionSeq: actions.rowsChecked, actionHash: actions.tailHash,
      }));
      this.appendSessionEvent("", "seal", this.legacyNotesHash());
      const rows = this.db.prepare("SELECT * FROM sessions ORDER BY session_id").all() as unknown as SessionRow[];
      for (const row of rows) {
        this.appendSessionEvent(row.session_id, "baseline", this.sessionStateHash(row));
      }
      return this.readHead()!;
    });
  }

  /** The current signed head, for storing outside this database. Throws if
   * the chain does not verify, so a bad state is never exported as good. */
  exportHead(): ChainHead {
    return this.withTransaction(() => {
      const result = this.verifyChain();
      if (!result.valid) throw new Error(`Cannot export head: chain is invalid (${result.reason}).`);
      return this.readHead()!;
    });
  }

  createSession(params: CreateSessionParams) {
    const sessionId = params.sessionId ?? crypto.randomUUID();
    const now = new Date().toISOString();
    // As specified by the API pass: session starts with "default unassigned
    // outcome states" -- outcome/usability/attribution aren't known yet.
    const stmt = this.db.prepare(`
      INSERT INTO sessions (
        session_id, engineer_id, module_name, created_at_utc, last_updated_at_utc
      ) VALUES (?, ?, ?, ?, ?)
    `);
    // session_outcome defaults to 'IN_PROGRESS' at the schema level;
    // usability_rating / fault_attribution / attribution_reason stay
    // NULL until updateSessionOutcome() is called.
    return this.withTransaction(() => {
      stmt.run(sessionId, params.engineerId, params.moduleName, now, now);
      this.appendSessionEvent(sessionId, "created", this.sessionStateHash(this.sessionRow(sessionId)!));
      return sessionId;
    });
  }

  updateSessionOutcome(params: UpdateSessionOutcomeParams) {
    const stmt = this.db.prepare(`
      UPDATE sessions
      SET session_outcome = ?, usability_rating = ?, fault_attribution = ?,
          attribution_reason = ?, drift_trigger = ?, last_updated_at_utc = ?
      WHERE session_id = ?
    `);
    this.withTransaction(() => {
      // Recording a new state over an edited row would launder the edit.
      const before = this.sessionRow(params.sessionId);
      const editedOutsideModule = before !== undefined && !this.sessionMatchesLog(before);
      const result = stmt.run(
        params.sessionOutcome,
        params.usabilityRating,
        params.faultAttribution,
        params.attributionReason,
        params.driftTrigger ?? null,
        new Date().toISOString(),
        params.sessionId
      );
      if (result.changes === 0) {
        throw new Error(`No session found with id ${params.sessionId}; update was a no-op.`);
      }
      // Checked after the UPDATE so the frozen-session trigger reports first;
      // throwing here rolls the UPDATE back.
      if (editedOutsideModule) {
        throw new Error(`Session ${params.sessionId} does not match the audit log. Refusing to update it.`);
      }
      this.appendSessionEvent(params.sessionId, "outcome", this.sessionStateHash(this.sessionRow(params.sessionId)!));
    });
  }

  logAction(params: LogActionParams) {
    // BEGIN IMMEDIATE takes the write lock up front, so the outcome check
    // and the INSERT below execute as one atomic unit — no other
    // connection can close the session in the gap between them (flag #7).
    return this.withTransaction(() => {
      const sessionRow = this.db
        .prepare("SELECT session_outcome FROM sessions WHERE session_id = ?")
        .get(params.sessionId) as { session_outcome: string } | undefined;

      if (!sessionRow) {
        throw new Error(`No session found with id ${params.sessionId}`);
      }
      if (sessionRow.session_outcome !== "IN_PROGRESS") {
        throw new Error(
          `Cannot log action: session ${params.sessionId} is already finalized (${sessionRow.session_outcome}).`
        );
      }

      if (params.idempotencyKey) {
        // Scoped to this session, not global -- red-team review #3, finding
        // #3: a global check meant session B could never use a key already
        // used by unrelated session A. The unique index below has the same
        // scoping as its backstop.
        const dup = this.db
          .prepare("SELECT event_id FROM actions WHERE session_id = ? AND idempotency_key = ?")
          .get(params.sessionId, params.idempotencyKey);
        if (dup) {
          throw new Error(
            `Duplicate action: idempotencyKey "${params.idempotencyKey}" was already logged for session ${params.sessionId}.`
          );
        }
      }

      // The head is read and advanced inside this BEGIN IMMEDIATE
      // transaction, which serializes all writers.
      const head = this.requireIntactHead();
      const chainSeq = head.actionSeq + 1;
      const prevHash = head.actionHash;

      const eventId = crypto.randomUUID();
      const timestampUtc = new Date().toISOString();
      const encryptedInputPayload = this.encryptPayload(params.inputPayload);
      const encryptedOutputPayload = this.encryptPayload(params.outputPayload);
      const rowHash = this.computeRowHash(prevHash, {
        eventId,
        sessionId: params.sessionId,
        timestampUtc,
        initiatorRole: params.initiatorRole,
        actionName: params.actionName,
        alignmentState: params.alignmentState,
        encryptedInputPayload,
        encryptedOutputPayload,
        idempotencyKey: params.idempotencyKey ?? null,
      }, 2, chainSeq, params.actionNotes ?? null);

      const stmt = this.db.prepare(`
        INSERT INTO actions (
          event_id, session_id, timestamp_utc, initiator_role, action_name,
          alignment_state, input_payload, output_payload, action_notes,
          idempotency_key, chain_seq, row_hash, hash_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 2)
      `);
      stmt.run(
        eventId,
        params.sessionId,
        timestampUtc,
        params.initiatorRole,
        params.actionName,
        params.alignmentState,
        encryptedInputPayload,
        encryptedOutputPayload,
        params.actionNotes ?? null,
        params.idempotencyKey ?? null,
        chainSeq,
        rowHash
      );
      this.writeHead(this.signHead({ ...head, actionSeq: chainSeq, actionHash: rowHash }));
      return eventId;
    });
  }

  /** Reads an action back and decrypts its payloads. Added alongside
   * payload encryption so the encrypted data is actually retrievable
   * through the module's own API, not just writable. */
  getAction(eventId: string) {
    const row = this.db
      .prepare("SELECT * FROM actions WHERE event_id = ?")
      .get(eventId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      ...row,
      input_payload: this.decryptPayload(row.input_payload as string),
      output_payload: this.decryptPayload(row.output_payload as string),
    };
  }

  /** Walks the actions table in chain order and checks two independent
   * things: (1) chain_seq has no gaps (a deleted row leaves one), and
   * (2) every row's stored row_hash matches what recomputing it from the
   * row's own columns plus the previous row's hash produces (an edited
   * row's stored hash no longer matches its own content). Stops at the
   * first violation rather than continuing, since a broken link makes
   * every later hash meaningless to check further.
   *
   * This is tamper-EVIDENT, not tamper-PROOF: a writer who has both DB
   * write access and this module's chainKey could rewrite a consistent
   * suffix of the chain. That's the same threat model AES-256-GCM
   * encryption already accepts for confidentiality (key + file = full
   * access) -- stated here explicitly rather than implied to be stronger
   * than it is. */
  private verifyActions(): VerifyResult & { tailHash: string } {
    const rows = this.db
      .prepare(
        `SELECT event_id, session_id, timestamp_utc, initiator_role, action_name,
                alignment_state, input_payload, output_payload, idempotency_key, chain_seq, row_hash,
                action_notes, hash_version
         FROM actions
         WHERE chain_seq IS NOT NULL
         ORDER BY chain_seq ASC`
      )
      .all() as Array<{
      event_id: string;
      session_id: string;
      timestamp_utc: string;
      initiator_role: string;
      action_name: string;
      alignment_state: string;
      input_payload: string;
      output_payload: string;
      idempotency_key: string | null;
      chain_seq: number;
      row_hash: string;
      action_notes: string | null;
      hash_version: number;
    }>;

    let expectedSeq = 1;
    let prevHash = CHAIN_GENESIS_HASH;

    for (const row of rows) {
      if (row.chain_seq !== expectedSeq) {
        return { valid: false, brokenAtSeq: expectedSeq, reason: "sequence_gap", rowsChecked: expectedSeq - 1, tailHash: prevHash };
      }
      const recomputed = this.computeRowHash(prevHash, {
        eventId: row.event_id,
        sessionId: row.session_id,
        timestampUtc: row.timestamp_utc,
        initiatorRole: row.initiator_role,
        actionName: row.action_name,
        alignmentState: row.alignment_state,
        encryptedInputPayload: row.input_payload,
        encryptedOutputPayload: row.output_payload,
        idempotencyKey: row.idempotency_key,
      }, row.hash_version, row.chain_seq, row.action_notes);
      if (recomputed !== row.row_hash) {
        return { valid: false, brokenAtSeq: row.chain_seq, reason: "hash_mismatch", rowsChecked: expectedSeq - 1, tailHash: prevHash };
      }
      prevHash = row.row_hash;
      expectedSeq++;
    }

    // A row with no chain_seq (possible only if the table was rebuilt) would
    // otherwise be invisible to the walk above.
    if (this.db.prepare("SELECT 1 FROM actions WHERE chain_seq IS NULL LIMIT 1").get()) {
      return { valid: false, reason: "sequence_gap", rowsChecked: rows.length, tailHash: prevHash };
    }

    return { valid: true, rowsChecked: rows.length, tailHash: prevHash };
  }

  /** Checks the action chain, the session chain, the session rows against
   * that chain, and the signed head. Stops at the first violation.
   *
   * Without expectedHead this cannot see a rollback of the whole database
   * (rows and head together) to an earlier valid state, or a total wipe.
   * Pass a head from exportHead() to catch those.
   *
   * Tamper-EVIDENT, not tamper-PROOF: whoever holds both the database file
   * and the key can rewrite a consistent history, which again only an
   * exported head detects. */
  verifyChain(options: { expectedHead?: ChainHead } = {}): VerifyResult {
    // One transaction, so a concurrent writer cannot move the tails mid-check.
    return this.withTransaction(() => {
      const { tailHash, ...actions } = this.verifyActions();
      if (!actions.valid) return actions;
      const fail = (reason: ChainBreakReason, extra: Partial<VerifyResult> = {}): VerifyResult => ({
        valid: false, reason, rowsChecked: actions.rowsChecked, ...extra,
      });

      const head = this.readHead();
      if (!head) return fail("unsealed");

      const events = this.db
        .prepare("SELECT seq, session_id, kind, state_hash, row_hash FROM session_events ORDER BY seq")
        .all() as Array<{ seq: number; session_id: string; kind: string; state_hash: string; row_hash: string }>;
      let prevHash = CHAIN_GENESIS_HASH;
      const latest = new Map<string, string>();
      for (const [index, event] of events.entries()) {
        if (event.seq !== index + 1) return fail("sequence_gap", { brokenAtSeq: index + 1 });
        const recomputed = this.sessionEventHash(prevHash, event.seq, event.session_id, event.kind, event.state_hash);
        if (recomputed !== event.row_hash) return fail("hash_mismatch", { brokenAtSeq: event.seq });
        prevHash = event.row_hash;
        if (event.kind === "seal") {
          if (event.state_hash !== this.legacyNotesHash()) return fail("hash_mismatch", { brokenAtSeq: event.seq });
        } else {
          latest.set(event.session_id, event.state_hash);
        }
      }

      if (!this.headMatchesTails(head)) return fail("head_mismatch");

      const rows = this.db.prepare("SELECT * FROM sessions").all() as unknown as SessionRow[];
      for (const row of rows) {
        if (latest.get(row.session_id) !== this.sessionStateHash(row)) {
          return fail("session_mismatch", { sessionId: row.session_id });
        }
        latest.delete(row.session_id);
      }
      const [deleted] = latest.keys();
      if (deleted !== undefined) return fail("session_mismatch", { sessionId: deleted });

      const anchor = options.expectedHead;
      if (anchor) {
        const actionAt = this.db.prepare("SELECT row_hash FROM actions WHERE chain_seq = ?").get(anchor.actionSeq) as
          | { row_hash: string }
          | undefined;
        const actionHash = anchor.actionSeq === 0 ? CHAIN_GENESIS_HASH : actionAt?.row_hash;
        const sessionHash = anchor.sessionSeq === 0 ? CHAIN_GENESIS_HASH : events[anchor.sessionSeq - 1]?.row_hash;
        if (
          anchor.signature !== this.signHead(anchor).signature ||
          anchor.actionHash !== actionHash ||
          anchor.sessionHash !== sessionHash
        ) {
          return fail("exported_head_mismatch");
        }
      }
      return actions;
    });
  }

  /** Reverses runMaintenance()'s archiving for a specific session
   * (flag #8 — previously there was no way back from is_archived=1). */
  unarchiveSession(sessionId: string) {
    const result = this.db
      .prepare("UPDATE sessions SET is_archived = 0 WHERE session_id = ?")
      .run(sessionId);
    if (result.changes === 0) {
      throw new Error(`No session found with id ${sessionId}; unarchive was a no-op.`);
    }
  }

  /** Archives closed sessions older than the retention window, then runs a
   * TRUNCATE checkpoint. A partial checkpoint is normal under concurrent
   * load and does not undo the archive, so it is reported via
   * `checkpoint.complete` rather than thrown -- the caller decides whether
   * to retry, alert, or ignore it. */
  runMaintenance(options: { retentionDays?: number } = {}): MaintenanceResult {
    const retentionDays = options.retentionDays ?? 30;
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();

    const archiveStmt = this.db.prepare(`
      UPDATE sessions
      SET is_archived = 1
      WHERE session_outcome != 'IN_PROGRESS'
        AND last_updated_at_utc < ?
        AND is_archived = 0
    `);
    const result = archiveStmt.run(cutoff);

    const row = this.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as
      | { busy: number; log: number; checkpointed: number }
      | undefined;
    if (!row) {
      throw new Error("PRAGMA wal_checkpoint(TRUNCATE) returned no row; checkpoint outcome unknown.");
    }
    const checkpoint: CheckpointResult = {
      busy: row.busy,
      log: row.log,
      checkpointed: row.checkpointed,
      complete: row.busy === 0 && row.log >= 0 && row.checkpointed === row.log,
    };

    return { archivedCount: Number(result.changes), checkpoint };
  }

  close() {
    this.db.close();
  }
}
