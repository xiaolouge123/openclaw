/**
 * Converts a structured CardSpec DSL into A2UI 0.8 JSONL.
 *
 * Skills return `_ui: { card: CardSpec }` in their tool result details.
 * The intercept layer calls `cardToJsonl()` to produce the JSONL string
 * that feeds into `agent.ui.request`.
 */

let _idSeq = 0;
function nextId(prefix: string): string {
  return `${prefix}_${++_idSeq}`;
}

export type CardItem = {
  label: string;
  value: string;
  description?: string;
  image?: string;
};

export type CardField = {
  label: string;
  value: string;
};

export type CardButton = {
  label: string;
  value: string;
};

export type CardSpec = {
  /** Card title */
  title?: string;
  /** Card body text */
  body?: string;
  /** Selectable items — each becomes a button */
  items?: CardItem[];
  /** Read-only key-value fields */
  fields?: CardField[];
  /** Action buttons (confirm/cancel etc.) */
  buttons?: CardButton[];
  /** Image URL displayed at the top of the card */
  image?: string;
  /** Action name used in the userAction response (default: "user_choice") */
  actionName?: string;
};

export type UiSpec = {
  /** Structured card DSL — auto-converted to A2UI JSONL */
  card?: CardSpec;
  /** Raw A2UI JSONL — passed through directly */
  jsonl?: string;
  /** Timeout in ms (default 300_000) */
  timeoutMs?: number;
};

// ---------------------------------------------------------------------------
// Internal A2UI 0.8 component builders
// ---------------------------------------------------------------------------

type A2Component = Record<string, unknown>;

function textComp(id: string, text: string, usageHint?: string): A2Component {
  const props: Record<string, unknown> = { text: { literalString: text } };
  if (usageHint) {
    props.usageHint = usageHint;
  }
  return { id, component: { Text: props } };
}

function imageComp(id: string, url: string): A2Component {
  return {
    id,
    component: {
      Image: {
        url: { literalString: url },
        usageHint: "mediumFeature",
        fit: "contain",
      },
    },
  };
}

function buttonComp(id: string, childId: string, actionName: string, value: string): A2Component {
  return {
    id,
    component: {
      Button: {
        child: childId,
        action: {
          name: actionName,
          context: [{ key: "choice", value: { literalString: value } }],
        },
      },
    },
  };
}

function columnComp(id: string, children: string[]): A2Component {
  return {
    id,
    component: { Column: { children: { explicitList: children } } },
  };
}

function rowComp(id: string, children: string[]): A2Component {
  return {
    id,
    component: { Row: { children: { explicitList: children } } },
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Convert a CardSpec into A2UI 0.8 JSONL string.
 *
 * The output is two newline-separated JSON messages:
 *   1. beginRendering — declares the surface and root component
 *   2. surfaceUpdate  — all components
 */
export function cardToJsonl(card: CardSpec): string {
  const components: A2Component[] = [];
  const rootChildren: string[] = [];
  const actionName = card.actionName ?? "user_choice";

  // Header image
  if (card.image) {
    const id = nextId("img");
    components.push(imageComp(id, card.image));
    rootChildren.push(id);
  }

  // Title
  if (card.title) {
    const id = nextId("title");
    components.push(textComp(id, card.title, "h2"));
    rootChildren.push(id);
  }

  // Body
  if (card.body) {
    const id = nextId("body");
    components.push(textComp(id, card.body, "body"));
    rootChildren.push(id);
  }

  // Fields (read-only key-value pairs)
  if (card.fields && card.fields.length > 0) {
    for (const field of card.fields) {
      const id = nextId("field");
      components.push(textComp(id, `**${field.label}:** ${field.value}`, "body"));
      rootChildren.push(id);
    }
  }

  // Selectable items (each renders as an image+label row button)
  if (card.items && card.items.length > 0) {
    for (const item of card.items) {
      const btnId = nextId("btn");

      if (item.image) {
        // Row: [image, column[label, description]] wrapped in a button
        const imgId = nextId("item_img");
        const lblId = nextId("item_lbl");
        const colChildren = [lblId];

        components.push(imageComp(imgId, item.image));
        components.push(textComp(lblId, item.label));

        if (item.description) {
          const descId = nextId("item_desc");
          components.push(textComp(descId, item.description, "caption"));
          colChildren.push(descId);
        }

        const colId = nextId("item_col");
        components.push(columnComp(colId, colChildren));

        const rowId = nextId("item_row");
        components.push(rowComp(rowId, [imgId, colId]));

        components.push(buttonComp(btnId, rowId, actionName, item.value));
      } else {
        // Simple button with text label
        const lblId = nextId("item_lbl");
        components.push(textComp(lblId, item.label));

        if (item.description) {
          const descId = nextId("item_desc");
          components.push(textComp(descId, item.description, "caption"));
          const colId = nextId("item_col");
          components.push(columnComp(colId, [lblId, descId]));
          components.push(buttonComp(btnId, colId, actionName, item.value));
        } else {
          components.push(buttonComp(btnId, lblId, actionName, item.value));
        }
      }

      rootChildren.push(btnId);
    }
  }

  // Action buttons (confirm, cancel, etc.)
  if (card.buttons && card.buttons.length > 0) {
    for (const btn of card.buttons) {
      const btnId = nextId("btn");
      const lblId = nextId("lbl");
      components.push(textComp(lblId, btn.label));
      components.push(buttonComp(btnId, lblId, actionName, btn.value));
      rootChildren.push(btnId);
    }
  }

  if (rootChildren.length === 0) {
    return "";
  }

  const rootId = "root";
  components.push(columnComp(rootId, rootChildren));

  const beginRendering = JSON.stringify({
    beginRendering: { surfaceId: "@default", root: rootId },
  });
  const surfaceUpdate = JSON.stringify({
    surfaceUpdate: { surfaceId: "@default", components },
  });

  return `${beginRendering}\n${surfaceUpdate}`;
}

/**
 * Resolve a UiSpec into a JSONL string.
 * If `card` is provided, converts via `cardToJsonl`.
 * If `jsonl` is provided, passes through directly.
 */
export function resolveUiSpecJsonl(ui: UiSpec): string {
  if (ui.jsonl && ui.jsonl.trim()) {
    return ui.jsonl;
  }
  if (ui.card) {
    return cardToJsonl(ui.card);
  }
  return "";
}
