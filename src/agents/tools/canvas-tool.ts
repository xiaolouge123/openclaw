import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Type } from "@sinclair/typebox";
import { writeBase64ToFile } from "../../cli/nodes-camera.js";
import { canvasSnapshotTempPath, parseCanvasSnapshotPayload } from "../../cli/nodes-canvas.js";
import type { OpenClawConfig } from "../../config/config.js";
import { logVerbose, shouldLogVerbose } from "../../globals.js";
import { isInboundPathAllowed } from "../../media/inbound-path-policy.js";
import { getDefaultMediaLocalRoots } from "../../media/local-roots.js";
import { imageMimeFromFormat } from "../../media/mime.js";
import { resolveImageSanitizationLimits } from "../image-sanitization.js";
import { optionalStringEnum, stringEnum } from "../schema/typebox.js";
import { type AnyAgentTool, imageResult, jsonResult, readStringParam } from "./common.js";
import { callGatewayTool, readGatewayCallOptions } from "./gateway.js";
import { resolveNodeId } from "./nodes-utils.js";

const CANVAS_ACTIONS = [
  "present",
  "hide",
  "navigate",
  "eval",
  "snapshot",
  "a2ui_push",
  "a2ui_reset",
  "web_ui_push",
] as const;

const CANVAS_SNAPSHOT_FORMATS = ["png", "jpg", "jpeg"] as const;

async function readJsonlFromPath(jsonlPath: string): Promise<string> {
  const trimmed = jsonlPath.trim();
  if (!trimmed) {
    return "";
  }
  const resolved = path.resolve(trimmed);
  const roots = getDefaultMediaLocalRoots();
  if (!isInboundPathAllowed({ filePath: resolved, roots })) {
    if (shouldLogVerbose()) {
      logVerbose(`Blocked canvas jsonlPath outside allowed roots: ${resolved}`);
    }
    throw new Error("jsonlPath outside allowed roots");
  }
  const canonical = await fs.realpath(resolved).catch(() => resolved);
  if (!isInboundPathAllowed({ filePath: canonical, roots })) {
    if (shouldLogVerbose()) {
      logVerbose(`Blocked canvas jsonlPath outside allowed roots: ${canonical}`);
    }
    throw new Error("jsonlPath outside allowed roots");
  }
  return await fs.readFile(canonical, "utf8");
}

// Flattened schema: runtime validates per-action requirements.
const CanvasToolSchema = Type.Object({
  action: stringEnum(CANVAS_ACTIONS),
  gatewayUrl: Type.Optional(Type.String()),
  gatewayToken: Type.Optional(Type.String()),
  timeoutMs: Type.Optional(Type.Number()),
  node: Type.Optional(Type.String()),
  // present
  target: Type.Optional(Type.String()),
  x: Type.Optional(Type.Number()),
  y: Type.Optional(Type.Number()),
  width: Type.Optional(Type.Number()),
  height: Type.Optional(Type.Number()),
  // navigate
  url: Type.Optional(Type.String()),
  // eval
  javaScript: Type.Optional(Type.String()),
  // snapshot
  outputFormat: optionalStringEnum(CANVAS_SNAPSHOT_FORMATS),
  maxWidth: Type.Optional(Type.Number()),
  quality: Type.Optional(Type.Number()),
  delayMs: Type.Optional(Type.Number()),
  // a2ui_push / web_ui_push
  jsonl: Type.Optional(Type.String()),
  jsonlPath: Type.Optional(Type.String()),
  // web_ui_push: assign a stable ID so the card can be reopened later without retransmitting data
  storeId: Type.Optional(Type.String()),
  // web_ui_push: reopen a previously stored card by its storeId (no jsonl needed)
  reopenId: Type.Optional(Type.String()),
});

export function createCanvasTool(options?: { config?: OpenClawConfig }): AnyAgentTool {
  const imageSanitization = resolveImageSanitizationLimits(options?.config);
  return {
    label: "Canvas",
    name: "canvas",
    description:
      'Control node canvases (present/hide/navigate/eval/snapshot/A2UI) and push interactive UI cards to the Web Control UI. Use web_ui_push to display interactive cards in the Web UI chat and await the user\'s response. For web_ui_push: pass jsonl (the card JSON) plus optional storeId (a stable key to cache the card for later reopen, e.g. "menu:slug") as separate tool parameters. To reopen a previously stored card without retransmitting data, pass reopenId (the storeId used earlier) instead of jsonl — do NOT embed storeId or reopenId inside the jsonl content. Use snapshot to capture the rendered UI.',
    parameters: CanvasToolSchema,
    execute: async (_toolCallId, args) => {
      const params = args as Record<string, unknown>;
      const action = readStringParam(params, "action", { required: true });
      const gatewayOpts = readGatewayCallOptions(params);

      // web_ui_push does not need a canvas node — handle it before resolveNodeId.
      if (action === "web_ui_push") {
        const storeId =
          typeof params.storeId === "string" && params.storeId.trim()
            ? params.storeId.trim()
            : null;
        const reopenId =
          typeof params.reopenId === "string" && params.reopenId.trim()
            ? params.reopenId.trim()
            : null;

        const DEFAULT_WEB_UI_TIMEOUT_MS = 300_000;
        const uiTimeoutMs =
          typeof params.timeoutMs === "number" &&
          Number.isFinite(params.timeoutMs) &&
          params.timeoutMs > 0
            ? params.timeoutMs
            : DEFAULT_WEB_UI_TIMEOUT_MS;
        // WS timeout must exceed the server-side UI timeout so the gateway handler
        // resolves before the WebSocket layer disconnects.
        const wsTimeoutMs = uiTimeoutMs + 15_000;
        const webUiGatewayOpts = { ...gatewayOpts, timeoutMs: wsTimeoutMs };

        // reopenId path: reuse stored jsonl on the server — no retransmission needed.
        if (reopenId) {
          const result = await callGatewayTool("agent.ui.request", webUiGatewayOpts, {
            reopenId,
            timeoutMs: uiTimeoutMs,
          });
          if (result?.timedOut) {
            return jsonResult({ timedOut: true });
          }
          return jsonResult({ userAction: result?.userAction ?? null });
        }

        let jsonl =
          typeof params.jsonl === "string" && params.jsonl.trim()
            ? params.jsonl
            : typeof params.jsonlPath === "string" && params.jsonlPath.trim()
              ? await readJsonlFromPath(params.jsonlPath)
              : "";
        if (!jsonl.trim()) {
          throw new Error("jsonl or jsonlPath required for web_ui_push");
        }

        // Pass { card: ... } UiSpec through to the frontend as-is.
        // The frontend native card renderer handles it with proper styling.
        // Only convert { jsonl: ... } envelope (raw JSONL wrapper).
        try {
          const parsed = JSON.parse(jsonl.trim());
          if (parsed && typeof parsed === "object" && !parsed.card && parsed.jsonl) {
            const inner = typeof parsed.jsonl === "string" ? parsed.jsonl.trim() : "";
            if (inner) {
              jsonl = inner;
            }
          }
        } catch {
          // Not a single JSON object — already multi-line JSONL, pass through
        }

        const gatewayParams: Record<string, unknown> = { jsonl, timeoutMs: uiTimeoutMs };
        if (storeId) {
          gatewayParams.storeId = storeId;
        }
        const result = await callGatewayTool("agent.ui.request", webUiGatewayOpts, gatewayParams);
        if (result?.timedOut) {
          return jsonResult({ timedOut: true });
        }
        return jsonResult({ userAction: result?.userAction ?? null });
      }

      const nodeId = await resolveNodeId(
        gatewayOpts,
        readStringParam(params, "node", { trim: true }),
        true,
      );

      const invoke = async (command: string, invokeParams?: Record<string, unknown>) =>
        await callGatewayTool("node.invoke", gatewayOpts, {
          nodeId,
          command,
          params: invokeParams,
          idempotencyKey: crypto.randomUUID(),
        });

      switch (action) {
        case "present": {
          const placement = {
            x: typeof params.x === "number" ? params.x : undefined,
            y: typeof params.y === "number" ? params.y : undefined,
            width: typeof params.width === "number" ? params.width : undefined,
            height: typeof params.height === "number" ? params.height : undefined,
          };
          const invokeParams: Record<string, unknown> = {};
          // Accept both `target` and `url` for present to match common caller expectations.
          // `target` remains the canonical field for CLI compatibility.
          const presentTarget =
            readStringParam(params, "target", { trim: true }) ??
            readStringParam(params, "url", { trim: true });
          if (presentTarget) {
            invokeParams.url = presentTarget;
          }
          if (
            Number.isFinite(placement.x) ||
            Number.isFinite(placement.y) ||
            Number.isFinite(placement.width) ||
            Number.isFinite(placement.height)
          ) {
            invokeParams.placement = placement;
          }
          await invoke("canvas.present", invokeParams);
          return jsonResult({ ok: true });
        }
        case "hide":
          await invoke("canvas.hide", undefined);
          return jsonResult({ ok: true });
        case "navigate": {
          // Support `target` as an alias so callers can reuse the same field across present/navigate.
          const url =
            readStringParam(params, "url", { trim: true }) ??
            readStringParam(params, "target", { required: true, trim: true, label: "url" });
          await invoke("canvas.navigate", { url });
          return jsonResult({ ok: true });
        }
        case "eval": {
          const javaScript = readStringParam(params, "javaScript", {
            required: true,
          });
          const raw = (await invoke("canvas.eval", { javaScript })) as {
            payload?: { result?: string };
          };
          const result = raw?.payload?.result;
          if (result) {
            return {
              content: [{ type: "text", text: result }],
              details: { result },
            };
          }
          return jsonResult({ ok: true });
        }
        case "snapshot": {
          const formatRaw =
            typeof params.outputFormat === "string" ? params.outputFormat.toLowerCase() : "png";
          const format = formatRaw === "jpg" || formatRaw === "jpeg" ? "jpeg" : "png";
          const maxWidth =
            typeof params.maxWidth === "number" && Number.isFinite(params.maxWidth)
              ? params.maxWidth
              : undefined;
          const quality =
            typeof params.quality === "number" && Number.isFinite(params.quality)
              ? params.quality
              : undefined;
          const raw = (await invoke("canvas.snapshot", {
            format,
            maxWidth,
            quality,
          })) as { payload?: unknown };
          const payload = parseCanvasSnapshotPayload(raw?.payload);
          const filePath = canvasSnapshotTempPath({
            ext: payload.format === "jpeg" ? "jpg" : payload.format,
          });
          await writeBase64ToFile(filePath, payload.base64);
          const mimeType = imageMimeFromFormat(payload.format) ?? "image/png";
          return await imageResult({
            label: "canvas:snapshot",
            path: filePath,
            base64: payload.base64,
            mimeType,
            details: { format: payload.format },
            imageSanitization,
          });
        }
        case "a2ui_push": {
          const jsonl =
            typeof params.jsonl === "string" && params.jsonl.trim()
              ? params.jsonl
              : typeof params.jsonlPath === "string" && params.jsonlPath.trim()
                ? await readJsonlFromPath(params.jsonlPath)
                : "";
          if (!jsonl.trim()) {
            throw new Error("jsonl or jsonlPath required");
          }
          await invoke("canvas.a2ui.pushJSONL", { jsonl });
          return jsonResult({ ok: true });
        }
        case "a2ui_reset":
          await invoke("canvas.a2ui.reset", undefined);
          return jsonResult({ ok: true });
        default:
          throw new Error(`Unknown action: ${action}`);
      }
    },
  };
}
