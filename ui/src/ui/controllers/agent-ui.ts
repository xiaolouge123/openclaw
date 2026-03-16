export type AgentUiRequest = {
  id: string;
  jsonl: string;
  createdAtMs: number;
  expiresAtMs: number;
};

export type AgentUiResolved = {
  id: string;
  userAction?: Record<string, unknown>;
  ts?: number | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseAgentUiRequested(payload: unknown): AgentUiRequest | null {
  if (!isRecord(payload)) {
    return null;
  }
  const id = typeof payload.id === "string" ? payload.id.trim() : "";
  const jsonl = typeof payload.jsonl === "string" ? payload.jsonl : "";
  if (!id || !jsonl) {
    return null;
  }
  const createdAtMs = typeof payload.createdAtMs === "number" ? payload.createdAtMs : 0;
  const expiresAtMs = typeof payload.expiresAtMs === "number" ? payload.expiresAtMs : 0;
  if (!createdAtMs || !expiresAtMs) {
    return null;
  }
  return { id, jsonl, createdAtMs, expiresAtMs };
}

export function parseAgentUiResolved(payload: unknown): AgentUiResolved | null {
  if (!isRecord(payload)) {
    return null;
  }
  const id = typeof payload.id === "string" ? payload.id.trim() : "";
  if (!id) {
    return null;
  }
  return {
    id,
    userAction: isRecord(payload.userAction) ? payload.userAction : undefined,
    ts: typeof payload.ts === "number" ? payload.ts : null,
  };
}

export function pruneAgentUiQueue(queue: AgentUiRequest[]): AgentUiRequest[] {
  const now = Date.now();
  return queue.filter((entry) => entry.expiresAtMs > now);
}

export function addAgentUiRequest(
  queue: AgentUiRequest[],
  entry: AgentUiRequest,
): AgentUiRequest[] {
  const next = pruneAgentUiQueue(queue).filter((item) => item.id !== entry.id);
  next.push(entry);
  return next;
}

export function removeAgentUiRequest(queue: AgentUiRequest[], id: string): AgentUiRequest[] {
  return pruneAgentUiQueue(queue).filter((entry) => entry.id !== id);
}
