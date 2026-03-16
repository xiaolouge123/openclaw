import {
  AgentUiManager,
  DEFAULT_AGENT_UI_TIMEOUT_MS,
  type AgentUiRequest,
} from "../agent-ui-manager.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

export function createAgentUiHandlers(manager: AgentUiManager): GatewayRequestHandlers {
  return {
    /**
     * Called by canvas-tool (via callGatewayTool) to push A2UI JSONL to the Web UI
     * and block until the user responds or the request times out.
     *
     * Params: { jsonl: string, timeoutMs?: number, id?: string }
     * Response: { userAction: Record<string, unknown> } | { timedOut: true }
     */
    "agent.ui.request": async ({ params, respond, context }) => {
      const p = params as {
        jsonl?: unknown;
        timeoutMs?: unknown;
        id?: unknown;
        storeId?: unknown;
        reopenId?: unknown;
      };

      const timeoutMs =
        typeof p.timeoutMs === "number" && Number.isFinite(p.timeoutMs) && p.timeoutMs > 0
          ? p.timeoutMs
          : DEFAULT_AGENT_UI_TIMEOUT_MS;

      const explicitId = typeof p.id === "string" && p.id.trim().length > 0 ? p.id.trim() : null;
      const storeId =
        typeof p.storeId === "string" && p.storeId.trim().length > 0 ? p.storeId.trim() : null;
      const reopenId =
        typeof p.reopenId === "string" && p.reopenId.trim().length > 0 ? p.reopenId.trim() : null;

      // reopenId path: look up stored jsonl and re-broadcast without LLM retransmission
      let jsonl: string;
      if (reopenId) {
        const stored = manager.getStoredJsonl(reopenId);
        if (!stored) {
          respond(
            false,
            undefined,
            errorShape(
              ErrorCodes.INVALID_REQUEST,
              `no stored jsonl found for reopenId '${reopenId}'`,
            ),
          );
          return;
        }
        jsonl = stored;
      } else {
        jsonl = typeof p.jsonl === "string" ? p.jsonl.trim() : "";
        if (!jsonl) {
          respond(
            false,
            undefined,
            errorShape(ErrorCodes.INVALID_REQUEST, "jsonl is required for agent.ui.request"),
          );
          return;
        }
      }

      if (explicitId && manager.getSnapshot(explicitId)) {
        respond(
          false,
          undefined,
          errorShape(ErrorCodes.INVALID_REQUEST, "agent ui id already pending"),
        );
        return;
      }

      const request: AgentUiRequest = { jsonl };
      const record = manager.create(request, timeoutMs, explicitId);

      let actionPromise: Promise<Record<string, unknown> | null>;
      try {
        actionPromise = manager.register(record, timeoutMs);
      } catch (err) {
        respond(
          false,
          undefined,
          errorShape(ErrorCodes.INVALID_REQUEST, `registration failed: ${String(err)}`),
        );
        return;
      }

      // Persist jsonl under storeId so it can be reopened later without retransmission
      const effectiveStoreId = storeId ?? reopenId;
      if (effectiveStoreId) {
        manager.storeJsonl(effectiveStoreId, jsonl);
      }

      // Broadcast to Web UI clients so they can render the A2UI surface
      context.broadcast(
        "agent.ui.requested",
        {
          id: record.id,
          jsonl: record.request.jsonl,
          createdAtMs: record.createdAtMs,
          expiresAtMs: record.expiresAtMs,
          storeId: effectiveStoreId ?? undefined,
        },
        { dropIfSlow: true },
      );

      const userAction = await actionPromise;

      if (userAction === null) {
        respond(true, { timedOut: true }, undefined);
        return;
      }

      respond(true, { userAction }, undefined);
    },

    /**
     * Called by the Web UI when the user interacts with an A2UI surface.
     *
     * Params: { id: string, userAction: Record<string, unknown> }
     */
    "agent.ui.respond": ({ params, respond, context }) => {
      const p = params as {
        id?: unknown;
        userAction?: unknown;
      };

      const id = typeof p.id === "string" ? p.id.trim() : "";
      if (!id) {
        respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "id is required"));
        return;
      }

      if (!p.userAction || typeof p.userAction !== "object" || Array.isArray(p.userAction)) {
        respond(
          false,
          undefined,
          errorShape(ErrorCodes.INVALID_REQUEST, "userAction must be an object"),
        );
        return;
      }

      const userAction = p.userAction as Record<string, unknown>;
      const snapshot = manager.getSnapshot(id);
      const ok = manager.resolve(id, userAction);
      if (!ok) {
        respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "unknown agent ui id"));
        return;
      }

      context.broadcast(
        "agent.ui.resolved",
        {
          id,
          userAction,
          ts: Date.now(),
          jsonl: snapshot?.request.jsonl,
        },
        { dropIfSlow: true },
      );

      respond(true, { ok: true }, undefined);
    },
  };
}
