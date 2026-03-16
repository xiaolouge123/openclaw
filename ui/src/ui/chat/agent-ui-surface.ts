import { ContextProvider } from "@lit/context";
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
// Import compiled a2ui renderer components from dist/ (pre-compiled JS with
// __esDecorate helpers). Importing from src/ TS directly causes Vite/esbuild
// to mis-handle TC39 standard decorators during production build.
import "../../../../vendor/a2ui/renderers/lit/dist/src/0.8/ui/ui.js";
import type { A2uiMessageProcessor } from "../../../../vendor/a2ui/renderers/lit/dist/src/0.8/data/model-processor.js";
import { create as createSignalProcessor } from "../../../../vendor/a2ui/renderers/lit/dist/src/0.8/data/signal-model-processor.js";
import type { StateEvent } from "../../../../vendor/a2ui/renderers/lit/dist/src/0.8/events/events.js";
import type {
  ServerToClientMessage,
  Theme,
} from "../../../../vendor/a2ui/renderers/lit/dist/src/0.8/types/types.js";
import { themeContext } from "../../../../vendor/a2ui/renderers/lit/dist/src/0.8/ui/context/theme.js";

type AgentUiSurfaceRespondEvent = CustomEvent<{
  id: string;
  userAction: Record<string, unknown>;
}>;

declare global {
  interface HTMLElementEventMap {
    "agent-ui-respond": AgentUiSurfaceRespondEvent;
  }
}

// ---------------------------------------------------------------------------
//  Native CardSpec types (mirror card-to-jsonl.ts on the backend)
// ---------------------------------------------------------------------------

type NativeCardItemSize = {
  id: string;
  label: string;
  price: number;
};

type NativeCardItemSubOption = {
  id: string;
  label: string;
  price?: number;
};

type NativeCardItemOption = {
  id: string;
  label: string;
  maxAllowed?: number;
  subOptions: NativeCardItemSubOption[];
};

type NativeCardItem = {
  label: string;
  value: string;
  description?: string;
  image?: string;
  pricingType?: "fixed" | "multi_size";
  sizes?: NativeCardItemSize[];
  options?: NativeCardItemOption[];
};

type NativeCardField = {
  label: string;
  value: string;
};

type NativeCardButton = {
  label: string;
  value: string;
};

type NativeCardMenuGroup = {
  category: string;
  items: NativeCardItem[];
};

type NativeCardSpec = {
  title?: string;
  body?: string;
  items?: NativeCardItem[];
  menuGroups?: NativeCardMenuGroup[];
  fields?: NativeCardField[];
  buttons?: NativeCardButton[];
  image?: string;
  actionName?: string;
};

// ---------------------------------------------------------------------------
//  A2UI theme (kept for A2UI fallback path)
// ---------------------------------------------------------------------------

const e: Record<string, boolean> = {};
const DEFAULT_THEME: Theme = {
  components: {
    AudioPlayer: e,
    Button: e,
    Card: e,
    Column: e,
    CheckBox: { container: e, element: e, label: e },
    DateTimeInput: { container: e, element: e, label: e },
    Divider: e,
    Image: {
      all: e,
      icon: e,
      avatar: e,
      smallFeature: e,
      mediumFeature: e,
      largeFeature: e,
      header: e,
    },
    Icon: e,
    List: e,
    Modal: { backdrop: e, element: e },
    MultipleChoice: { container: e, element: e, label: e },
    Row: e,
    Slider: { container: e, element: e, label: e },
    Tabs: { container: e, element: e, controls: { all: e, selected: e } },
    Text: { all: e, h1: e, h2: e, h3: e, h4: e, h5: e, caption: e, body: e },
    TextField: { container: e, element: e, label: e },
    Video: e,
  },
  additionalStyles: {
    Image: {
      width: "120px",
      height: "120px",
      "aspect-ratio": "1 / 1",
      "border-radius": "8px",
      overflow: "hidden",
      background: "#f0f0f0",
    },
  },
  elements: {
    a: e,
    audio: e,
    body: e,
    button: e,
    h1: e,
    h2: e,
    h3: e,
    h4: e,
    h5: e,
    iframe: e,
    input: e,
    p: e,
    pre: e,
    textarea: e,
    video: e,
  },
  markdown: {
    p: [],
    h1: [],
    h2: [],
    h3: [],
    h4: [],
    h5: [],
    ul: [],
    ol: [],
    li: [],
    a: [],
    strong: [],
    em: [],
  },
};

// ---------------------------------------------------------------------------
//  JSON helpers
// ---------------------------------------------------------------------------

type RawMsg = Record<string, unknown>;

function safeJsonParse(line: string): Record<string, unknown> | null {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    const fixed = line.replace(/(?<=:[ \t]*"(?:[^"\\]|\\.)*)(\n)/g, "\\n");
    try {
      return JSON.parse(fixed) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

let _idSeq = 0;
function nextId(prefix: string): string {
  return `${prefix}_${++_idSeq}`;
}

// ---------------------------------------------------------------------------
//  Try to extract a NativeCardSpec from raw jsonl
// ---------------------------------------------------------------------------

function tryExtractNativeCard(jsonl: string): NativeCardSpec | null {
  // Try parsing the whole string as a single JSON object first.
  // This handles pretty-printed / multi-line JSON that contains a top-level "card" key.
  // Fall back to single-line JSONL check only if the whole-string parse fails.
  let parsed = safeJsonParse(jsonl.trim());
  if (!parsed) {
    const lines = jsonl
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length !== 1) {
      return null;
    }
    parsed = safeJsonParse(lines[0]);
    if (!parsed) {
      return null;
    }
  }
  // Only take the native card path if the root object has a "card" key.
  if (!("card" in parsed)) {
    return null;
  }
  const card = parsed.card;
  if (!card || typeof card !== "object") {
    return null;
  }
  const c = card as Record<string, unknown>;
  // Must have at least one renderable field
  if (!c.title && !c.body && !c.items && !c.menuGroups && !c.buttons && !c.fields && !c.image) {
    return null;
  }

  // Normalize items: accept both `image` and `imageUrl` field names
  function normalizeItems(items: unknown[]): NativeCardItem[] {
    return (items as Record<string, unknown>[]).map((item) => {
      if (item.image === undefined && typeof item.imageUrl === "string") {
        return { ...item, image: item.imageUrl } as NativeCardItem;
      }
      return item as NativeCardItem;
    });
  }

  if (Array.isArray(c.items)) {
    c.items = normalizeItems(c.items);
  }

  // Normalize menuGroups items
  if (Array.isArray(c.menuGroups)) {
    c.menuGroups = (c.menuGroups as Record<string, unknown>[]).map((group) => ({
      ...group,
      items: Array.isArray(group.items) ? normalizeItems(group.items) : [],
    }));
  }

  return c as unknown as NativeCardSpec;
}

// ---------------------------------------------------------------------------
//  A2UI format normalizer (kept for non-card JSONL)
// ---------------------------------------------------------------------------

function convertFlatComponent(flat: Record<string, unknown>): Record<string, unknown> {
  const typeName = flat.component;
  if (typeof typeName !== "string") {
    return flat;
  }
  const { id, weight, component: _type, ...rest } = flat;
  if (Array.isArray(rest.children)) {
    rest.children = { explicitList: rest.children };
  }
  if (typeName === "Text" && typeof rest.text === "string") {
    rest.text = { literalString: rest.text };
  }
  if (typeof rest.label === "string") {
    rest.label = { literalString: rest.label };
  }
  if (typeName === "Image" && rest.url === undefined && typeof rest.src === "string") {
    rest.url = rest.src;
    delete rest.src;
  }
  if (typeof rest.url === "string") {
    rest.url = { literalString: rest.url };
  }
  if (typeName === "Icon" && typeof rest.name === "string") {
    rest.name = { literalString: rest.name };
  }
  const result: Record<string, unknown> = { id, component: { [typeName]: rest } };
  if (weight !== undefined) {
    result.weight = weight;
  }
  return result;
}

function isSimplifiedFormat(msgs: RawMsg[]): boolean {
  return msgs.some(
    (m) => m.type === "card" || m.type === "actions" || m.type === "fields" || m.type === "text",
  );
}

function convertSimplifiedToA2ui08(msgs: RawMsg[]): ServerToClientMessage[] {
  const components: Record<string, unknown>[] = [];
  const rootChildren: string[] = [];
  for (const msg of msgs) {
    switch (msg.type) {
      case "card": {
        if (typeof msg.title === "string" && msg.title) {
          const id = nextId("title");
          components.push({
            id,
            component: { Text: { text: { literalString: msg.title }, usageHint: "h2" } },
          });
          rootChildren.push(id);
        }
        if (typeof msg.body === "string" && msg.body) {
          const id = nextId("body");
          components.push({
            id,
            component: { Text: { text: { literalString: msg.body }, usageHint: "body" } },
          });
          rootChildren.push(id);
        }
        break;
      }
      case "text": {
        if (typeof msg.text === "string" && msg.text) {
          const id = nextId("txt");
          components.push({
            id,
            component: { Text: { text: { literalString: msg.text }, usageHint: "body" } },
          });
          rootChildren.push(id);
        }
        break;
      }
      case "fields": {
        const fields = Array.isArray(msg.fields) ? msg.fields : [];
        for (const field of fields) {
          if (typeof field !== "object" || field === null) {
            continue;
          }
          const f = field as Record<string, unknown>;
          const label = typeof f.label === "string" ? f.label : "";
          const value = typeof f.value === "string" ? f.value : "";
          if (!label && !value) {
            continue;
          }
          const id = nextId("field");
          components.push({
            id,
            component: {
              Text: { text: { literalString: `**${label}:** ${value}` }, usageHint: "body" },
            },
          });
          rootChildren.push(id);
        }
        break;
      }
      case "actions": {
        const buttons = Array.isArray(msg.buttons) ? msg.buttons : [];
        const actName = typeof msg.actionName === "string" ? msg.actionName : "user_choice";
        for (const btn of buttons) {
          if (typeof btn !== "object" || btn === null) {
            continue;
          }
          const b = btn as Record<string, unknown>;
          const label = typeof b.label === "string" ? b.label : "Button";
          const value = typeof b.value === "string" ? b.value : label;
          const btnId = nextId("btn");
          const lblId = nextId("lbl");
          components.push({ id: lblId, component: { Text: { text: { literalString: label } } } });
          components.push({
            id: btnId,
            component: {
              Button: {
                child: lblId,
                action: {
                  name: actName,
                  context: [{ key: "choice", value: { literalString: value } }],
                },
              },
            },
          });
          rootChildren.push(btnId);
        }
        break;
      }
    }
  }
  if (rootChildren.length === 0) {
    return [];
  }
  const rootId = "root";
  components.push({
    id: rootId,
    component: { Column: { children: { explicitList: rootChildren } } },
  });
  return [
    { beginRendering: { surfaceId: "@default", root: rootId } } as unknown as ServerToClientMessage,
    { surfaceUpdate: { surfaceId: "@default", components } } as unknown as ServerToClientMessage,
  ];
}

function normalizeA2ui09Messages(raw: RawMsg[]): ServerToClientMessage[] {
  const out: ServerToClientMessage[] = [];
  const componentsBySurface = new Map<string, Record<string, unknown>[]>();
  for (const msg of raw) {
    if (msg.beginRendering || msg.surfaceUpdate || msg.dataModelUpdate || msg.deleteSurface) {
      out.push(msg as ServerToClientMessage);
      continue;
    }
    const uc = msg.updateComponents as Record<string, unknown> | undefined;
    if (uc && Array.isArray(uc.components)) {
      const surfaceId = (uc.surfaceId as string) || "@default";
      const converted = (uc.components as Record<string, unknown>[]).map(convertFlatComponent);
      if (!componentsBySurface.has(surfaceId)) {
        componentsBySurface.set(surfaceId, []);
      }
      componentsBySurface.get(surfaceId)!.push(...converted);
      out.push({
        surfaceUpdate: { surfaceId, components: converted },
      } as unknown as ServerToClientMessage);
      continue;
    }
    const cs = msg.createSurface as Record<string, unknown> | undefined;
    if (cs) {
      const surfaceId = (cs.surfaceId as string) || "@default";
      out.push({
        beginRendering: { surfaceId, root: "__pending__" },
      } as unknown as ServerToClientMessage);
      continue;
    }
  }
  for (const msg of out) {
    const br = (msg as Record<string, unknown>).beginRendering as
      | Record<string, unknown>
      | undefined;
    if (br && br.root === "__pending__") {
      const surfaceId = br.surfaceId as string;
      const comps = componentsBySurface.get(surfaceId);
      if (comps && comps.length > 0) {
        const rootComp = comps.find((c) => c.id === "root") ?? comps[0];
        br.root = rootComp.id as string;
      } else {
        br.root = "root";
      }
    }
  }
  out.sort((a, b) => {
    const aHas = "beginRendering" in (a as Record<string, unknown>);
    const bHas = "beginRendering" in (b as Record<string, unknown>);
    if (aHas && !bHas) {
      return -1;
    }
    if (!aHas && bHas) {
      return 1;
    }
    return 0;
  });
  return out;
}

function fixStringValueFields(messages: ServerToClientMessage[]): ServerToClientMessage[] {
  const stringFields = ["url", "text", "label", "name"];
  for (const msg of messages) {
    const su = (msg as Record<string, unknown>).surfaceUpdate as
      | { components?: Record<string, unknown>[] }
      | undefined;
    if (!su?.components) {
      continue;
    }
    for (const comp of su.components) {
      const inner = comp.component;
      if (typeof inner !== "object" || inner === null) {
        continue;
      }
      for (const [typeName, typeProps] of Object.entries(inner as Record<string, unknown>)) {
        if (typeof typeProps !== "object" || typeProps === null) {
          continue;
        }
        const props = typeProps as Record<string, unknown>;
        if (typeName === "Image" && props.url === undefined && typeof props.src === "string") {
          props.url = props.src;
          delete props.src;
        }
        if (typeName === "Image" && props.fit === undefined) {
          props.fit = "contain";
        }
        for (const field of stringFields) {
          if (typeof props[field] === "string") {
            props[field] = { literalString: props[field] };
          }
        }
      }
    }
  }
  return messages;
}

function pruneDanglingRefs(messages: ServerToClientMessage[]): ServerToClientMessage[] {
  for (const msg of messages) {
    const su = (msg as Record<string, unknown>).surfaceUpdate as
      | { components?: Record<string, unknown>[] }
      | undefined;
    if (!su?.components) {
      continue;
    }
    const ids = new Set<string>();
    for (const comp of su.components) {
      if (typeof comp.id === "string") {
        ids.add(comp.id);
      }
    }
    for (const comp of su.components) {
      const inner = comp.component;
      if (typeof inner !== "object" || inner === null) {
        continue;
      }
      for (const typeProps of Object.values(inner as Record<string, unknown>)) {
        if (typeof typeProps !== "object" || typeProps === null) {
          continue;
        }
        const props = typeProps as Record<string, unknown>;
        const children = props.children as Record<string, unknown> | undefined;
        if (children && Array.isArray(children.explicitList)) {
          children.explicitList = (children.explicitList as string[]).filter(
            (id) => typeof id === "string" && ids.has(id),
          );
        }
        if (typeof props.child === "string" && !ids.has(props.child)) {
          delete props.child;
        }
      }
    }
  }
  return messages;
}

function patchRequiredFields(messages: ServerToClientMessage[]): ServerToClientMessage[] {
  for (const msg of messages) {
    const su = (msg as Record<string, unknown>).surfaceUpdate as
      | { components?: Record<string, unknown>[] }
      | undefined;
    if (!su?.components) {
      continue;
    }
    const ids = new Set<string>();
    for (const comp of su.components) {
      if (typeof comp.id === "string") {
        ids.add(comp.id);
      }
    }
    for (const comp of su.components) {
      const inner = comp.component;
      if (typeof inner !== "object" || inner === null) {
        continue;
      }
      for (const [typeName, typeProps] of Object.entries(inner as Record<string, unknown>)) {
        if (typeof typeProps !== "object" || typeProps === null) {
          continue;
        }
        const props = typeProps as Record<string, unknown>;
        if (typeName === "Button") {
          if (!props.child || (typeof props.child === "string" && !ids.has(props.child))) {
            const lblId = nextId("_autolbl");
            su.components.push({
              id: lblId,
              component: {
                Text: {
                  text: {
                    literalString:
                      (typeof props.label === "string" ? props.label : null) ??
                      (typeof props.text === "string" ? props.text : null) ??
                      "Button",
                  },
                },
              },
            });
            ids.add(lblId);
            props.child = lblId;
            delete props.label;
            delete props.text;
          }
          if (!props.action) {
            props.action = {
              name: "button_click",
              context: [
                {
                  key: "id",
                  value: {
                    literalString: typeof comp.id === "string" ? comp.id : "unknown",
                  },
                },
              ],
            };
          }
        }
        if (typeName === "Text" && !props.text) {
          props.text = { literalString: "" };
        }
        if (typeName === "CheckBox") {
          if (!props.label || typeof props.label === "string") {
            props.label = { literalString: typeof props.label === "string" ? props.label : "" };
          }
          if (
            props.value === undefined ||
            props.value === null ||
            typeof props.value === "boolean"
          ) {
            props.value = { literalBoolean: Boolean(props.value ?? false) };
          }
        }
        if (typeName === "TextField") {
          if (!props.label || typeof props.label === "string") {
            props.label = { literalString: typeof props.label === "string" ? props.label : "" };
          }
        }
        if (typeName === "Slider") {
          if (
            props.value === undefined ||
            props.value === null ||
            typeof props.value === "number"
          ) {
            props.value = { literalNumber: Number(props.value ?? 0) };
          }
        }
        if (typeName === "DateTimeInput") {
          if (!props.value || typeof props.value === "string") {
            props.value = { literalString: typeof props.value === "string" ? props.value : "" };
          }
        }
        if (
          (typeName === "Column" || typeName === "Row" || typeName === "List") &&
          !props.children
        ) {
          props.children = { explicitList: [] };
        }
        if (typeName === "Image" && !props.url) {
          props.url = { literalString: "" };
        }
      }
    }
  }
  return messages;
}

function extractFallbackText(rawMessages: RawMsg[]): string {
  const pieces: string[] = [];
  for (const msg of rawMessages) {
    const uc = msg.updateComponents as Record<string, unknown> | undefined;
    const su = msg.surfaceUpdate as Record<string, unknown> | undefined;
    const comps = (uc?.components ?? su?.components) as Record<string, unknown>[] | undefined;
    if (Array.isArray(comps)) {
      for (const comp of comps) {
        if (typeof comp.text === "string" && comp.text) {
          pieces.push(comp.text);
        }
        const inner = comp.component;
        if (typeof inner === "object" && inner !== null) {
          for (const typeProps of Object.values(inner as Record<string, unknown>)) {
            if (typeof typeProps !== "object" || typeProps === null) {
              continue;
            }
            const p = typeProps as Record<string, unknown>;
            const txt = p.text;
            if (typeof txt === "string") {
              pieces.push(txt);
            } else if (typeof txt === "object" && txt !== null) {
              const sv = txt as Record<string, unknown>;
              if (typeof sv.literalString === "string") {
                pieces.push(sv.literalString);
              } else if (typeof sv.literal === "string") {
                pieces.push(sv.literal);
              }
            }
          }
        }
      }
    }
    if (typeof msg.title === "string" && msg.title) {
      pieces.push(msg.title);
    }
    if (typeof msg.body === "string" && msg.body) {
      pieces.push(msg.body);
    }
    if (typeof msg.text === "string" && msg.text) {
      pieces.push(msg.text);
    }
  }
  return pieces.join("\n");
}

function normalizeA2uiMessages(raw: RawMsg[]): ServerToClientMessage[] {
  if (raw.length === 0) {
    return [];
  }
  let messages: ServerToClientMessage[];
  if (isSimplifiedFormat(raw)) {
    messages = convertSimplifiedToA2ui08(raw);
  } else {
    messages = normalizeA2ui09Messages(raw);
  }
  messages = fixStringValueFields(messages);
  messages = pruneDanglingRefs(messages);
  messages = patchRequiredFields(messages);
  return messages;
}

// ---------------------------------------------------------------------------
//  Component
// ---------------------------------------------------------------------------

@customElement("openclaw-agent-ui-surface")
export class AgentUiSurface extends LitElement {
  @property() requestId = "";
  @property() jsonl = "";
  @property({ type: Number }) expiresAtMs = 0;

  static styles = css`
    :host {
      display: block;
    }

    /* ------------------------------------------------------------------ */
    /*  Native card styles                                                 */
    /* ------------------------------------------------------------------ */

    .nc {
      color: #1a1a1a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 14px;
      line-height: 1.5;
      max-height: 70vh;
      overflow-y: auto;
    }
    .nc::-webkit-scrollbar {
      width: 6px;
    }
    .nc::-webkit-scrollbar-track {
      background: transparent;
    }
    .nc::-webkit-scrollbar-thumb {
      background: #d4d4d8;
      border-radius: 3px;
    }

    .nc__image {
      width: 100%;
      max-height: 200px;
      object-fit: cover;
      border-radius: 8px;
      margin-bottom: 12px;
    }

    .nc__title {
      margin: 0 0 4px;
      font-size: 17px;
      font-weight: 600;
      color: #111;
    }

    .nc__body {
      margin: 0 0 12px;
      color: #555;
      font-size: 13px;
    }

    .nc__fields {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 4px 12px;
      margin-bottom: 12px;
      font-size: 13px;
    }
    .nc__field-label {
      font-weight: 500;
      color: #666;
      white-space: nowrap;
    }
    .nc__field-value {
      color: #333;
    }

    .nc__items {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-bottom: 12px;
    }

    .nc__item {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 12px;
      border: 1px solid #e4e4e7;
      border-radius: 10px;
      background: #fafafa;
      cursor: pointer;
      transition:
        background 0.15s,
        border-color 0.15s,
        box-shadow 0.15s;
      text-align: left;
      font: inherit;
      color: inherit;
      width: 100%;
      box-sizing: border-box;
    }
    .nc__item:hover {
      background: #f0f4ff;
      border-color: #93b4f8;
      box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.12);
    }
    .nc__item:active {
      background: #e0e9ff;
    }

    .nc__item-img {
      width: 44px;
      height: 44px;
      border-radius: 6px;
      object-fit: cover;
      flex-shrink: 0;
      background: #eee;
    }

    .nc__item-text {
      flex: 1;
      min-width: 0;
    }
    .nc__item-label {
      font-weight: 500;
      font-size: 14px;
      color: #222;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .nc__item-desc {
      font-size: 12px;
      color: #888;
      margin-top: 1px;
    }

    .nc__buttons {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 4px;
    }

    .nc__btn {
      flex: 1 1 auto;
      min-width: 80px;
      padding: 8px 16px;
      border: 1px solid #d4d4d8;
      border-radius: 8px;
      background: #fff;
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      color: #333;
      cursor: pointer;
      transition:
        background 0.15s,
        border-color 0.15s;
      text-align: center;
    }
    .nc__btn:hover {
      background: #f4f4f5;
      border-color: #a1a1aa;
    }
    .nc__btn:active {
      background: #e8e8eb;
    }

    .nc--responded {
      opacity: 0.5;
      pointer-events: none;
    }

    .nc__tabs {
      display: flex;
      gap: 4px;
      overflow-x: auto;
      margin-bottom: 10px;
      padding-bottom: 2px;
      scrollbar-width: none;
    }
    .nc__tabs::-webkit-scrollbar {
      display: none;
    }

    .nc__tab {
      flex-shrink: 0;
      padding: 4px 12px;
      border: 1px solid #e4e4e7;
      border-radius: 16px;
      background: transparent;
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      color: #555;
      cursor: pointer;
      transition:
        background 0.15s,
        border-color 0.15s,
        color 0.15s;
      white-space: nowrap;
    }
    .nc__tab:hover {
      background: #f0f4ff;
      border-color: #93b4f8;
      color: #3b82f6;
    }
    .nc__tab--active {
      background: #3b82f6;
      border-color: #3b82f6;
      color: #fff;
    }
    .nc__tab--active:hover {
      background: #2563eb;
      border-color: #2563eb;
      color: #fff;
    }

    /* ------------------------------------------------------------------ */
    /*  Item detail panel                                                  */
    /* ------------------------------------------------------------------ */

    .nc__detail {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .nc__detail-back {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: none;
      border: none;
      padding: 0;
      font: inherit;
      font-size: 13px;
      color: #3b82f6;
      cursor: pointer;
      margin-bottom: 4px;
    }
    .nc__detail-back:hover {
      text-decoration: underline;
    }

    .nc__detail-header {
      display: flex;
      gap: 12px;
      align-items: flex-start;
    }
    .nc__detail-img {
      width: 72px;
      height: 72px;
      border-radius: 8px;
      object-fit: cover;
      flex-shrink: 0;
      background: #eee;
    }
    .nc__detail-info {
      flex: 1;
      min-width: 0;
    }
    .nc__detail-name {
      font-size: 16px;
      font-weight: 600;
      color: #111;
      margin-bottom: 4px;
    }
    .nc__detail-desc {
      font-size: 13px;
      color: #666;
    }

    .nc__detail-section-label {
      font-size: 12px;
      font-weight: 600;
      color: #666;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      margin-bottom: 6px;
    }

    .nc__sizes {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .nc__size-btn {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 12px;
      border: 1.5px solid #e4e4e7;
      border-radius: 8px;
      background: #fff;
      font: inherit;
      font-size: 13px;
      cursor: pointer;
      transition:
        border-color 0.15s,
        background 0.15s;
      text-align: left;
    }
    .nc__size-btn:hover {
      border-color: #93b4f8;
      background: #f0f4ff;
    }
    .nc__size-btn--selected {
      border-color: #3b82f6;
      background: #eff6ff;
      color: #1d4ed8;
    }
    .nc__size-price {
      font-weight: 500;
      color: #333;
    }
    .nc__size-btn--selected .nc__size-price {
      color: #1d4ed8;
    }

    .nc__qty {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .nc__qty-btn {
      width: 32px;
      height: 32px;
      border: 1px solid #d4d4d8;
      border-radius: 50%;
      background: #fff;
      font: inherit;
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition:
        background 0.15s,
        border-color 0.15s;
    }
    .nc__qty-btn:hover {
      background: #f4f4f5;
      border-color: #a1a1aa;
    }
    .nc__qty-btn:disabled {
      opacity: 0.35;
      cursor: not-allowed;
    }
    .nc__qty-value {
      font-size: 16px;
      font-weight: 600;
      min-width: 24px;
      text-align: center;
    }

    .nc__options {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .nc__option-group {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .nc__option-group-label {
      font-size: 12px;
      font-weight: 600;
      color: #666;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .nc__option-group-hint {
      font-size: 11px;
      color: #999;
      margin-top: -4px;
    }
    .nc__suboption {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 6px 10px;
      border: 1px solid #e4e4e7;
      border-radius: 7px;
      background: #fafafa;
      font: inherit;
      font-size: 13px;
      cursor: pointer;
      transition:
        border-color 0.15s,
        background 0.15s;
      text-align: left;
    }
    .nc__suboption:hover {
      border-color: #93b4f8;
      background: #f0f4ff;
    }
    .nc__suboption--selected {
      border-color: #3b82f6;
      background: #eff6ff;
      color: #1d4ed8;
    }
    .nc__suboption-price {
      font-size: 12px;
      color: #888;
      margin-left: 8px;
      flex-shrink: 0;
    }
    .nc__suboption--selected .nc__suboption-price {
      color: #3b82f6;
    }

    .nc__detail-add {
      padding: 10px 16px;
      border: none;
      border-radius: 10px;
      background: #3b82f6;
      color: #fff;
      font: inherit;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s;
      width: 100%;
    }
    .nc__detail-add:hover {
      background: #2563eb;
    }
    .nc__detail-add:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    /* ------------------------------------------------------------------ */
    /*  A2UI fallback styles                                               */
    /* ------------------------------------------------------------------ */

    .agent-ui-card {
      color: #1a1a1a;
      font-family: var(--font-body, -apple-system, BlinkMacSystemFont, sans-serif);
      font-size: 14px;
      line-height: 1.5;
    }
    .agent-ui-expired {
      color: #71717a;
      font-size: 13px;
      font-style: italic;
    }
    .agent-ui-fallback__text {
      white-space: pre-wrap;
      margin-bottom: 8px;
    }
    .agent-ui-fallback__hint {
      color: #71717a;
      font-size: 12px;
      font-style: italic;
    }
    .agent-ui-responded {
      opacity: 0.5;
      pointer-events: none;
    }

    a2ui-surface {
      --color-scheme: light;
      --font-family: var(--font-body, -apple-system, BlinkMacSystemFont, sans-serif);
      --font-family-flex: var(--font-body, -apple-system, BlinkMacSystemFont, sans-serif);
      --n-0: #000;
      --n-10: #1a1a1a;
      --n-20: #333;
      --n-30: #4d4d4d;
      --n-40: #666;
      --n-50: #808080;
      --n-60: #999;
      --n-70: #b3b3b3;
      --n-80: #ccc;
      --n-90: #e5e5e5;
      --n-95: #f0f0f0;
      --n-100: #fff;
      color: #1a1a1a;
    }
  `;

  _themeProvider = new ContextProvider(this, {
    context: themeContext,
    initialValue: DEFAULT_THEME,
  });

  #processor: A2uiMessageProcessor | null = null;
  #nativeCard: NativeCardSpec | null = null;
  #parsed = false;
  #expired = false;
  #responded = false;
  #fallbackText: string | null = null;
  #activeTab = 0;
  // Detail panel state: item being previewed before adding to cart
  #detailItem: NativeCardItem | null = null;
  #detailSizeId: string | null = null;
  #detailQty = 1;
  #detailActionName = "select_dish";
  // optionId → Set of selected subOption ids
  #detailOptionSelections = new Map<string, Set<string>>();

  override connectedCallback() {
    super.connectedCallback();
    this.#initProcessor();
    if (this.expiresAtMs > 0) {
      const delay = Math.max(0, this.expiresAtMs - Date.now() + 500);
      window.setTimeout(() => {
        this.#expired = true;
        this.requestUpdate();
      }, delay);
    }
  }

  override updated(changed: PropertyValues) {
    if (changed.has("jsonl") && this.jsonl) {
      this.#initProcessor();
    }
  }

  #initProcessor() {
    if (!this.jsonl || this.#parsed) {
      return;
    }

    // Try native card path first (fast, good styling)
    const native = tryExtractNativeCard(this.jsonl);
    if (native) {
      this.#nativeCard = native;
      this.#parsed = true;
      this.requestUpdate();
      return;
    }

    // A2UI JSONL path
    const lines = this.jsonl
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const rawMessages = lines.map((line) => safeJsonParse(line)).filter(Boolean) as RawMsg[];
    if (rawMessages.length === 0) {
      console.warn("[agent-ui-surface] no valid JSON lines found");
      return;
    }
    try {
      const processor = createSignalProcessor();
      const messages = normalizeA2uiMessages(rawMessages);
      processor.processMessages(messages);
      this.#processor = processor;
      this.#parsed = true;
      this.requestUpdate();
    } catch (err) {
      console.error("[agent-ui-surface] initProcessor failed:", err);
      this.#parsed = true;
      this.#fallbackText = extractFallbackText(rawMessages);
      this.requestUpdate();
    }
  }

  #fireRespond(actionName: string, value: string) {
    if (!this.requestId || this.#responded) {
      return;
    }
    this.#responded = true;
    this.requestUpdate();
    this.dispatchEvent(
      new CustomEvent("agent-ui-respond", {
        detail: {
          id: this.requestId,
          userAction: { name: actionName, context: { choice: value } },
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #handleA2uiAction(event: StateEvent<"a2ui.action">) {
    event.stopPropagation();
    if (!this.requestId || this.#responded) {
      return;
    }
    this.#responded = true;
    this.requestUpdate();
    const action = event.detail.action;
    const context: Record<string, unknown> = {};
    if (Array.isArray(action.context)) {
      for (const binding of action.context) {
        if (typeof binding.key === "string") {
          const val = binding.value;
          if (val.literalString !== undefined) {
            context[binding.key] = val.literalString;
          } else if (val.literalNumber !== undefined) {
            context[binding.key] = val.literalNumber;
          } else if (val.literalBoolean !== undefined) {
            context[binding.key] = val.literalBoolean;
          } else if (val.path !== undefined) {
            const sourceComp = event.detail.sourceComponent;
            const data =
              sourceComp && this.#processor ? this.#processor.getData(sourceComp, val.path) : null;
            context[binding.key] = data ?? null;
          }
        }
      }
    }
    this.dispatchEvent(
      new CustomEvent("agent-ui-respond", {
        detail: { id: this.requestId, userAction: { name: action.name, context } },
        bubbles: true,
        composed: true,
      }),
    );
  }

  // -----------------------------------------------------------------------
  //  Native card renderer
  // -----------------------------------------------------------------------

  #openDetail(item: NativeCardItem, actionName: string) {
    this.#detailItem = item;
    this.#detailActionName = actionName;
    this.#detailSizeId = null;
    this.#detailQty = 1;
    this.#detailOptionSelections = new Map();
    this.requestUpdate();
  }

  #toggleSubOption(optionId: string, subId: string, maxAllowed: number) {
    if (!this.#detailOptionSelections.has(optionId)) {
      this.#detailOptionSelections.set(optionId, new Set());
    }
    const sel = this.#detailOptionSelections.get(optionId)!;
    if (sel.has(subId)) {
      sel.delete(subId);
    } else if (sel.size < maxAllowed) {
      sel.add(subId);
    }
    this.requestUpdate();
  }

  #renderDetailPanel(): TemplateResult {
    const item = this.#detailItem!;
    const sizes = item.sizes ?? [];
    const options = item.options ?? [];
    const isMultiSize = item.pricingType === "multi_size" || sizes.length > 0;
    const canAdd = !isMultiSize || this.#detailSizeId !== null;

    const selectedSize = sizes.find((s) => s.id === this.#detailSizeId) ?? null;
    // Show price: selected size price, or from description for fixed items
    const priceLabel = selectedSize
      ? `$${selectedSize.price.toFixed(2)}`
      : isMultiSize
        ? ""
        : (item.description ?? "");

    return html`
      <div class="nc__detail">
        <button class="nc__detail-back" @click=${() => {
          this.#detailItem = null;
          this.requestUpdate();
        }}>
          ← Back
        </button>
        <div class="nc__detail-header">
          ${item.image ? html`<img class="nc__detail-img" src=${item.image} alt="" />` : nothing}
          <div class="nc__detail-info">
            <div class="nc__detail-name">${item.label}</div>
            ${priceLabel ? html`<div class="nc__detail-desc">${priceLabel}</div>` : nothing}
          </div>
        </div>

        ${
          isMultiSize && sizes.length > 0
            ? html`
              <div>
                <div class="nc__detail-section-label">Select size</div>
                <div class="nc__sizes">
                  ${sizes.map(
                    (s) => html`
                      <button
                        class=${
                          this.#detailSizeId === s.id
                            ? "nc__size-btn nc__size-btn--selected"
                            : "nc__size-btn"
                        }
                        @click=${() => {
                          this.#detailSizeId = s.id;
                          this.requestUpdate();
                        }}
                      >
                        <span>${s.label}</span>
                        <span class="nc__size-price">$${s.price.toFixed(2)}</span>
                      </button>
                    `,
                  )}
                </div>
              </div>
            `
            : nothing
        }

        ${
          options.length > 0
            ? html`
                <div class="nc__options">
                  ${options.map(
                    (opt) => html`
                      <div class="nc__option-group">
                        <div class="nc__option-group-label">${opt.label}</div>
                        ${
                          opt.maxAllowed && opt.maxAllowed > 1
                            ? html`<div class="nc__option-group-hint">Choose up to ${opt.maxAllowed}</div>`
                            : nothing
                        }
                        ${opt.subOptions.map((sub) => {
                          const sel = this.#detailOptionSelections.get(opt.id);
                          const isSelected = sel?.has(sub.id) ?? false;
                          return html`
                              <button
                                class=${isSelected ? "nc__suboption nc__suboption--selected" : "nc__suboption"}
                                @click=${() => this.#toggleSubOption(opt.id, sub.id, opt.maxAllowed ?? 1)}
                              >
                                <span>${sub.label}</span>
                                ${sub.price ? html`<span class="nc__suboption-price">+$${sub.price.toFixed(2)}</span>` : nothing}
                              </button>
                            `;
                        })}
                      </div>
                    `,
                  )}
                </div>
              `
            : nothing
        }

        <div>
          <div class="nc__detail-section-label">Quantity</div>
          <div class="nc__qty">
            <button
              class="nc__qty-btn"
              ?disabled=${this.#detailQty <= 1}
              @click=${() => {
                if (this.#detailQty > 1) {
                  this.#detailQty--;
                  this.requestUpdate();
                }
              }}
            >−</button>
            <span class="nc__qty-value">${this.#detailQty}</span>
            <button
              class="nc__qty-btn"
              @click=${() => {
                this.#detailQty++;
                this.requestUpdate();
              }}
            >+</button>
          </div>
        </div>

        <button
          class="nc__detail-add"
          ?disabled=${!canAdd}
          @click=${() => {
            if (!canAdd) {
              return;
            }
            const context: Record<string, unknown> = {
              choice: item.value,
              quantity: this.#detailQty,
            };
            if (this.#detailSizeId !== null) {
              context.sizeId = this.#detailSizeId;
            }
            // Include selected sub-options per option group
            const selectedOptions: Record<string, string[]> = {};
            for (const [optId, subIds] of this.#detailOptionSelections) {
              if (subIds.size > 0) {
                selectedOptions[optId] = [...subIds];
              }
            }
            if (Object.keys(selectedOptions).length > 0) {
              context.selectedOptions = selectedOptions;
            }
            this.#detailItem = null;
            if (!this.requestId || this.#responded) {
              return;
            }
            this.#responded = true;
            this.requestUpdate();
            this.dispatchEvent(
              new CustomEvent("agent-ui-respond", {
                detail: {
                  id: this.requestId,
                  userAction: { name: this.#detailActionName, context },
                },
                bubbles: true,
                composed: true,
              }),
            );
          }}
        >
          ${isMultiSize && !this.#detailSizeId ? "Select a size to continue" : `Add ${this.#detailQty > 1 ? this.#detailQty + "× " : ""}to cart`}
        </button>
      </div>
    `;
  }

  #renderItems(items: NativeCardItem[], actionName: string): TemplateResult {
    return html`
      <div class="nc__items">
        ${items.map(
          (item) => html`
            <button
              class="nc__item"
              @click=${() => {
                // Items with pricingType are dishes — show detail panel.
                // Other items (e.g. merchant selections) fire respond directly.
                if (item.pricingType !== undefined) {
                  this.#openDetail(item, actionName);
                } else {
                  this.#fireRespond(actionName, item.value);
                }
              }}
            >
              ${item.image ? html`<img class="nc__item-img" src=${item.image} alt="" />` : nothing}
              <div class="nc__item-text">
                <div class="nc__item-label">${item.label}</div>
                ${
                  item.description
                    ? html`<div class="nc__item-desc">${item.description}</div>`
                    : nothing
                }
              </div>
            </button>
          `,
        )}
      </div>
    `;
  }

  #renderNativeCard(card: NativeCardSpec): TemplateResult {
    // Show item detail panel when user taps a dish
    if (this.#detailItem) {
      return html`<div class="nc">${this.#renderDetailPanel()}</div>`;
    }

    const cls = this.#responded ? "nc nc--responded" : "nc";
    const actionName = card.actionName ?? "user_choice";

    // menuGroups path: tab switcher + grouped items
    const groups = card.menuGroups;
    const hasGroups = groups && groups.length > 0;
    const activeTab = hasGroups ? Math.min(this.#activeTab, groups.length - 1) : 0;

    return html`
      <div class=${cls}>
        ${card.image ? html`<img class="nc__image" src=${card.image} alt="" />` : nothing}
        ${card.title ? html`<div class="nc__title">${card.title}</div>` : nothing}
        ${card.body ? html`<div class="nc__body">${card.body}</div>` : nothing}
        ${
          card.fields && card.fields.length > 0
            ? html`<div class="nc__fields">
              ${card.fields.map(
                (f) => html`
                  <span class="nc__field-label">${f.label}</span>
                  <span class="nc__field-value">${f.value}</span>
                `,
              )}
            </div>`
            : nothing
        }
        ${
          hasGroups
            ? html`
              <div class="nc__tabs">
                ${groups.map(
                  (g, i) => html`
                    <button
                      class=${i === activeTab ? "nc__tab nc__tab--active" : "nc__tab"}
                      @click=${() => {
                        this.#activeTab = i;
                        this.requestUpdate();
                      }}
                    >${g.category}</button>
                  `,
                )}
              </div>
              ${
                groups[activeTab].items.length > 0
                  ? this.#renderItems(groups[activeTab].items, actionName)
                  : html`
                      <div class="nc__body">No items in this category.</div>
                    `
              }
            `
            : card.items && card.items.length > 0
              ? this.#renderItems(card.items, actionName)
              : nothing
        }
        ${
          card.buttons && card.buttons.length > 0
            ? html`<div class="nc__buttons">
              ${card.buttons.map(
                (btn) => html`
                  <button
                    class="nc__btn"
                    @click=${() => this.#fireRespond(actionName, btn.value)}
                  >${btn.label}</button>
                `,
              )}
            </div>`
            : nothing
        }
      </div>
    `;
  }

  // -----------------------------------------------------------------------
  //  Main render
  // -----------------------------------------------------------------------

  override render() {
    if (this.#expired) {
      return html`
        <div class="agent-ui-card"><div class="agent-ui-expired">UI request expired</div></div>
      `;
    }

    // Native card path
    if (this.#nativeCard) {
      return this.#renderNativeCard(this.#nativeCard);
    }

    // A2UI fallback
    if (!this.#processor && this.#fallbackText !== null) {
      const cardClass = this.#responded
        ? "agent-ui-card agent-ui-fallback agent-ui-responded"
        : "agent-ui-card agent-ui-fallback";
      return html`
        <div class=${cardClass}>
          ${this.#fallbackText ? html`<div class="agent-ui-fallback__text">${this.#fallbackText}</div>` : nothing}
          <div class="agent-ui-fallback__hint">Interactive UI could not render. Please reply in text.</div>
        </div>
      `;
    }

    if (!this.#processor) {
      return nothing;
    }

    const processor = this.#processor;
    const surfaces = processor.getSurfaces();
    const firstEntry = surfaces.entries().next();
    if (firstEntry.done) {
      return nothing;
    }
    const [surfaceId, surface] = firstEntry.value;
    const cardClass = this.#responded ? "agent-ui-card agent-ui-responded" : "agent-ui-card";

    return html`
      <div class=${cardClass} @a2uiaction=${(e: StateEvent<"a2ui.action">) => this.#handleA2uiAction(e)}>
        <a2ui-surface .surfaceId=${surfaceId} .surface=${surface} .processor=${processor}></a2ui-surface>
      </div>
    `;
  }
}
