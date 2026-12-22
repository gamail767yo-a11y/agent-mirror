export {};

type FixtureMode = 'pass' | 'stale' | 'both-wrong' | 'drawer' | 'missing' | 'tool-error' | 'timeout' | 'rollback';
type ToolResponse = {
  isError?: boolean;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: { quantity: number };
};
type FixtureTool = {
  name: string;
  description: string;
  inputSchema: Readonly<Record<string, unknown>>;
  execute: (input: unknown, context?: { signal?: AbortSignal }) => Promise<ToolResponse>;
};

const mode = (new URL(location.href).searchParams.get('mode') ?? 'pass') as FixtureMode;
const badge = document.querySelector<HTMLOutputElement>('#cart-count')!;
const drawer = document.querySelector<HTMLElement>('#drawer')!;
const drawerQuantity = document.querySelector<HTMLElement>('#drawer-quantity')!;
const button = document.querySelector<HTMLButtonElement>('#add')!;
const storageKey = 'agent-mirror-demo-quantity';
const saved = Number(localStorage.getItem(storageKey));
let quantity = Number.isSafeInteger(saved) && saved >= 0 ? saved : 0;

function increment(amount: number): void {
  quantity += amount;
  localStorage.setItem(storageKey, String(quantity));
}

function render(openDrawer: boolean): void {
  badge.textContent = String(quantity);
  drawerQuantity.textContent = String(quantity);
  drawer.hidden = !openDrawer;
}

function failure(text: string): ToolResponse {
  return { isError: true, content: [{ type: 'text', text }] };
}

render(false);
button.addEventListener('click', () => {
  increment(1);
  if (mode !== 'both-wrong') render(true);
});

const tool: FixtureTool = {
  name: 'add_to_cart',
  description: 'Add the synthetic Orbit Desk Lamp to the local test cart; no purchase or external services.',
  inputSchema: {
    type: 'object',
    properties: { quantity: { type: 'integer', minimum: 1, maximum: 10 } },
    required: ['quantity'],
    additionalProperties: false,
  },
  async execute(input, { signal } = {}) {
    if (mode === 'timeout') {
      return new Promise<ToolResponse>(resolve => {
        const abort = () => resolve(failure('Synthetic tool aborted.'));
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
      });
    }
    if (mode === 'tool-error') return failure('Synthetic tool error.');
    const amount = input && typeof input === 'object' && Object.keys(input).length === 1 &&
      Object.hasOwn(input, 'quantity') && 'quantity' in input
      ? input.quantity
      : undefined;
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > 10) {
      return failure('Quantity must be an integer from 1 to 10.');
    }
    increment(amount);
    if (mode !== 'stale' && mode !== 'both-wrong') render(mode !== 'drawer');
    if (mode === 'rollback') {
      setTimeout(() => { increment(-amount); render(false); }, 250);
    }
    return {
      content: [{ type: 'text', text: 'Item added.' }],
      structuredContent: { quantity },
    };
  },
};

const fixture = globalThis as typeof globalThis & {
  __agentMirrorFixture?: {
    tools: () => Array<{ name: string }>;
    callTool: (name: string, input: unknown) => Promise<ToolResponse>;
  };
};
fixture.__agentMirrorFixture = Object.freeze({
  tools: () => mode === 'missing' ? [] : [{ name: tool.name }],
  callTool: (name, input) => mode !== 'missing' && name === tool.name
    ? tool.execute(input)
    : Promise.resolve(failure('Unknown synthetic tool.')),
});

// Chrome 152 removed navigator.modelContext. Keep producer registration on Document.
// The fixture adapter is explicit; a failed native registration is not treated as success.
const modelContext = (document as Document & {
  modelContext?: {
    registerTool: (definition: FixtureTool) => void | Promise<unknown>;
    waitForToolsUntil?: (promise: Promise<void>) => void;
  };
}).modelContext;
if (mode !== 'missing' && modelContext?.registerTool) {
  const ready = (async () => { await modelContext.registerTool(tool); })();
  modelContext.waitForToolsUntil?.(ready);
  try { await ready; }
  catch (error) { console.warn('Native WebMCP registration failed.', error); }
}
