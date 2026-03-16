/**
 * Tool execution wrapper that intercepts `_ui` in tool result details.
 *
 * When a tool (typically a Skill) returns `{ details: { _ui: UiSpec } }`,
 * this wrapper:
 *   1. Converts the UiSpec to A2UI JSONL (via card-to-jsonl)
 *   2. Sends `agent.ui.request` to the gateway
 *   3. Blocks until the user responds or timeout
 *   4. Merges `userAction` into the tool result content
 *
 * This eliminates the need for an extra LLM reasoning turn to decide
 * whether to show a card — the Skill's execute() declares the UI inline.
 */

import { DEFAULT_AGENT_UI_TIMEOUT_MS } from "../../gateway/agent-ui-manager.js";
import type { UiSpec } from "./card-to-jsonl.js";
import { resolveUiSpecJsonl } from "./card-to-jsonl.js";
import type { AnyAgentTool } from "./common.js";
import { callGatewayTool, readGatewayCallOptions } from "./gateway.js";

type UiInterceptOptions = {
  /** Gateway URL override (optional) */
  gatewayUrl?: string;
  /** Gateway token override (optional) */
  gatewayToken?: string;
};

/**
 * Extract `_ui` from a tool result's details object.
 * Returns null if not present or not a valid UiSpec shape.
 */
function extractUiSpec(result: unknown): UiSpec | null {
  if (!result || typeof result !== "object") {
    return null;
  }
  const r = result as Record<string, unknown>;
  const details = r.details;
  if (!details || typeof details !== "object") {
    return null;
  }
  const d = details as Record<string, unknown>;
  const ui = d._ui;
  if (!ui || typeof ui !== "object") {
    return null;
  }
  return ui as UiSpec;
}

/**
 * Wrap a tool's execute function to intercept `_ui` in the result.
 */
export function wrapToolWithUiIntercept(
  tool: AnyAgentTool,
  opts?: UiInterceptOptions,
): AnyAgentTool {
  const originalExecute = tool.execute;
  return {
    ...tool,
    execute: async (toolCallId, args, signal, onUpdate) => {
      const result = await originalExecute(toolCallId, args, signal, onUpdate);
      const uiSpec = extractUiSpec(result);
      if (!uiSpec) {
        return result;
      }

      const jsonl = resolveUiSpecJsonl(uiSpec);
      if (!jsonl) {
        return result;
      }

      const timeoutMs =
        typeof uiSpec.timeoutMs === "number" &&
        Number.isFinite(uiSpec.timeoutMs) &&
        uiSpec.timeoutMs > 0
          ? uiSpec.timeoutMs
          : DEFAULT_AGENT_UI_TIMEOUT_MS;

      // WS timeout must exceed the server-side UI timeout
      const wsTimeoutMs = timeoutMs + 15_000;
      const gatewayOpts = readGatewayCallOptions({
        gatewayUrl: opts?.gatewayUrl,
        gatewayToken: opts?.gatewayToken,
        timeoutMs: wsTimeoutMs,
      });

      try {
        const uiResult = await callGatewayTool("agent.ui.request", gatewayOpts, {
          jsonl,
          timeoutMs,
        });

        // Merge userAction into the tool result content so the LLM sees the user's choice
        const existingContent = Array.isArray(result.content) ? result.content : [];

        if (uiResult?.timedOut) {
          return {
            content: [
              ...existingContent,
              { type: "text", text: "[User did not respond to the interactive card in time]" },
            ],
            details: result.details,
          };
        }

        if (uiResult?.userAction) {
          return {
            content: [
              ...existingContent,
              {
                type: "text",
                text: `[User interaction result: ${JSON.stringify(uiResult.userAction)}]`,
              },
            ],
            details: result.details,
          };
        }
      } catch {
        // If UI request fails (e.g., no gateway, no web clients), return the original result.
        // The agent will see the data without the interactive card.
        // This is intentional — the _ui is best-effort.
      }

      return result;
    },
  };
}
