import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TotonoAnalytics } from "../src/index";

type Handler = (list: { getEntries: () => object[] }) => void;
let now = 0, state = "visible";
let handlers: Record<string, Handler>;
let listeners: Record<string, (() => void)[]>;
const listen = (type: string, handler: () => void) => { (listeners[type] ??= []).push(handler); };
const emit = (type: string, ...entries: object[]) => handlers[type]({ getEntries: () => entries });
const show = (next: string) => { state = next; listeners.visibilitychange?.forEach(handler => handler()); };
const clients: TotonoAnalytics[] = [];

beforeEach(() => {
  now = 100; state = "visible"; handlers = {}; listeners = {};
  vi.stubGlobal("performance", { now: () => now });
  vi.stubGlobal("document", { get visibilityState() { return state; }, addEventListener: listen, removeEventListener: vi.fn() });
  vi.stubGlobal("PerformanceObserver", class {
    static supportedEntryTypes = ["largest-contentful-paint", "event", "layout-shift"];
    constructor(private handler: Handler) {}
    observe({ type }: { type: string }) { handlers[type] = this.handler; }
    takeRecords() { return []; }
    disconnect() {}
  });
});
afterEach(() => { clients.splice(0).forEach(client => client.dispose()); vi.unstubAllGlobals(); });

function start() {
  const sent: Record<string, unknown>[] = [];
  const client = new TotonoAnalytics({ key: "k", source: false, context: {}, fetch: (async (_: unknown, init: RequestInit) => {
    sent.push(...JSON.parse(init.body as string).events);
    return new Response("{}", { status: 202 });
  }) as typeof fetch });
  clients.push(client);
  return { client, sent };
}

it("reports speed once and time for every page", async () => {
  const { client, sent } = start();
  client.measurePage("/boards");
  emit("largest-contentful-paint", { startTime: 900 }, { startTime: 1400.4 });
  emit("event", { interactionId: 1, duration: 120 }, { interactionId: 0, duration: 900 }, { interactionId: 2, duration: 80 });
  emit("layout-shift", { startTime: 500, value: 0.05, hadRecentInput: false }, { startTime: 900, value: 0.02, hadRecentInput: false },
    { startTime: 4000, value: 0.01, hadRecentInput: false }, { startTime: 4100, value: 0.9, hadRecentInput: true });
  now += 12_400;
  client.measurePage("/inbox");
  now += 3000;
  client.measurePage("/inbox");
  now += 2000;
  client.measurePage("/people");
  await client.flush();
  expect(sent).toMatchObject([
    { name: "page.measured", properties: { page: "/boards" }, loadMs: 1400, reactMs: 120, layoutShift: 0.07, activeSeconds: 12 },
    { name: "page.measured", properties: { page: "/inbox" }, layoutShift: 0, activeSeconds: 5 },
  ]);
  expect(sent[1]).not.toHaveProperty("loadMs");
  expect(sent[1]).not.toHaveProperty("reactMs");
});

it("counts only the time in front", async () => {
  const { client, sent } = start();
  client.measurePage("/boards");
  now += 4000; show("hidden");
  now += 60_000; show("visible");
  now += 3000; show("hidden");
  now += 60_000; client.measurePage("/inbox");
  await client.flush();
  // The first call may join an upload that was already on its way.
  await client.flush();
  expect(sent.map(event => event.activeSeconds)).toEqual([4, 3]);
  expect(sent[1]).not.toHaveProperty("layoutShift");
});

it("keeps speed measured after coming back to a page", async () => {
  const { client, sent } = start();
  client.measurePage("/boards");
  emit("event", { interactionId: 1, duration: 90 });
  now += 2000; show("hidden"); show("visible");
  emit("event", { interactionId: 2, duration: 176 });
  emit("layout-shift", { startTime: 3000, value: 0.04, hadRecentInput: false });
  now += 2000; client.measurePage("/inbox");
  await client.flush();
  await client.flush();
  expect(sent).toMatchObject([{ reactMs: 90, layoutShift: 0, activeSeconds: 2 }, { reactMs: 176, layoutShift: 0.04, activeSeconds: 2 }]);
});

it("stops at a page that is not measured", async () => {
  const { client, sent } = start();
  client.measurePage(null);
  client.measurePage("/boards");
  now += 3000; client.measurePage(null);
  now += 60_000; show("hidden"); show("visible");
  now += 60_000; client.measurePage("/boards");
  now += 2000; client.measurePage(null);
  await client.flush();
  await client.flush();
  expect(sent.map(event => event.activeSeconds)).toEqual([3, 2]);
});

it("leaves out loading of a page opened in the background", async () => {
  state = "hidden";
  const { client, sent } = start();
  client.measurePage("/boards");
  emit("largest-contentful-paint", { startTime: 30_000 });
  show("visible"); now += 2000; show("hidden");
  await client.flush();
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toHaveProperty("loadMs");
});

it("measures nothing without a call, after opting out or outside a browser", async () => {
  const { client, sent } = start();
  now += 5000; show("hidden"); show("visible");
  expect(handlers).toEqual({});
  client.measurePage("/boards");
  now += 5000;
  client.setOptOut(true);
  client.measurePage("/inbox");
  await client.flush();
  expect(sent).toEqual([]);
  expect(() => client.measurePage("")).toThrow("invalid_page");
  vi.stubGlobal("document", undefined);
  const outside = start();
  outside.client.measurePage("/boards");
  await outside.client.flush();
  expect(outside.sent).toEqual([]);
});
