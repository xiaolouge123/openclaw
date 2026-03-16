import { randomUUID } from "node:crypto";

// Grace period to keep resolved entries for late calls
const RESOLVED_ENTRY_GRACE_MS = 15_000;

// How long to keep stored jsonl available for reopen (30 minutes)
const STORED_JSONL_TTL_MS = 30 * 60 * 1000;

export const DEFAULT_AGENT_UI_TIMEOUT_MS = 300_000; // 5 minutes

export type AgentUiRequest = {
  jsonl: string;
};

export type AgentUiRecord = {
  id: string;
  request: AgentUiRequest;
  createdAtMs: number;
  expiresAtMs: number;
  resolvedAtMs?: number;
  userAction?: Record<string, unknown>;
  resolvedBy?: string | null;
};

type PendingEntry = {
  record: AgentUiRecord;
  resolve: (userAction: Record<string, unknown> | null) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  promise: Promise<Record<string, unknown> | null>;
};

export class AgentUiManager {
  private pending = new Map<string, PendingEntry>();
  // Stores jsonl by storeId for later reopen; entries auto-expire via setTimeout
  private storedJsonl = new Map<string, string>();

  create(request: AgentUiRequest, timeoutMs: number, id?: string | null): AgentUiRecord {
    const now = Date.now();
    const resolvedId = id && id.trim().length > 0 ? id.trim() : randomUUID();
    const record: AgentUiRecord = {
      id: resolvedId,
      request,
      createdAtMs: now,
      expiresAtMs: now + timeoutMs,
    };
    return record;
  }

  /**
   * Register a UI request record and return a promise that resolves when the user responds.
   */
  register(record: AgentUiRecord, timeoutMs: number): Promise<Record<string, unknown> | null> {
    const existing = this.pending.get(record.id);
    if (existing) {
      if (existing.record.resolvedAtMs === undefined) {
        return existing.promise;
      }
      throw new Error(`agent ui id '${record.id}' already resolved`);
    }
    let resolvePromise: (userAction: Record<string, unknown> | null) => void;
    let rejectPromise: (err: Error) => void;
    const promise = new Promise<Record<string, unknown> | null>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    const entry: PendingEntry = {
      record,
      resolve: resolvePromise!,
      reject: rejectPromise!,
      timer: null as unknown as ReturnType<typeof setTimeout>,
      promise,
    };
    entry.timer = setTimeout(() => {
      this.expire(record.id);
    }, timeoutMs);
    this.pending.set(record.id, entry);
    return promise;
  }

  /**
   * Store jsonl under storeId so it can be reopened later without retransmission.
   * Automatically expires after STORED_JSONL_TTL_MS.
   */
  storeJsonl(storeId: string, jsonl: string): void {
    this.storedJsonl.set(storeId, jsonl);
    setTimeout(() => {
      if (this.storedJsonl.get(storeId) === jsonl) {
        this.storedJsonl.delete(storeId);
      }
    }, STORED_JSONL_TTL_MS);
  }

  getStoredJsonl(storeId: string): string | null {
    return this.storedJsonl.get(storeId) ?? null;
  }

  resolve(
    recordId: string,
    userAction: Record<string, unknown>,
    resolvedBy?: string | null,
  ): boolean {
    const pending = this.pending.get(recordId);
    if (!pending) {
      return false;
    }
    if (pending.record.resolvedAtMs !== undefined) {
      return false;
    }
    clearTimeout(pending.timer);
    pending.record.resolvedAtMs = Date.now();
    pending.record.userAction = userAction;
    pending.record.resolvedBy = resolvedBy ?? null;
    pending.resolve(userAction);
    setTimeout(() => {
      if (this.pending.get(recordId) === pending) {
        this.pending.delete(recordId);
      }
    }, RESOLVED_ENTRY_GRACE_MS);
    return true;
  }

  expire(recordId: string, resolvedBy?: string | null): boolean {
    const pending = this.pending.get(recordId);
    if (!pending) {
      return false;
    }
    if (pending.record.resolvedAtMs !== undefined) {
      return false;
    }
    clearTimeout(pending.timer);
    pending.record.resolvedAtMs = Date.now();
    pending.record.userAction = undefined;
    pending.record.resolvedBy = resolvedBy ?? null;
    pending.resolve(null);
    setTimeout(() => {
      if (this.pending.get(recordId) === pending) {
        this.pending.delete(recordId);
      }
    }, RESOLVED_ENTRY_GRACE_MS);
    return true;
  }

  getSnapshot(recordId: string): AgentUiRecord | null {
    const entry = this.pending.get(recordId);
    return entry?.record ?? null;
  }

  awaitUserAction(recordId: string): Promise<Record<string, unknown> | null> | null {
    const entry = this.pending.get(recordId);
    return entry?.promise ?? null;
  }
}
