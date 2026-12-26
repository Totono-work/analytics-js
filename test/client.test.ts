// @vitest-environment node
import { afterEach, describe, it, expect, vi } from "vitest";
import { TotonoAnalytics } from "../src/index";
import { SDK_VERSION } from "../src/version";
const clients: TotonoAnalytics[] = [];
afterEach(() => {
  clients.forEach((c) => c.dispose());
  clients.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function client(
  request = vi.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response("{}", { status: 202 }),
  ),
) {
  const c = new TotonoAnalytics({
    key: "tta_test",
    fetch: request,
  });
  clients.push(c);
  return { c, request };
}
describe("JavaScript analytics client", () => {
  it("sends the shared API contract and identifies only future events", async () => {
    const { c, request } = client();
    c.track("before");
    c.identify("customer");
    c.track("after", { amount: 12 });
    await c.flush();
    const events = JSON.parse(request.mock.calls[0][1]!.body as string).events;
    expect(events[0].customerId).toBeUndefined();
    expect(events[1].customerId).toBe("customer");
    expect(events[1].platform).toBe("web");
    expect(events[0].id).not.toBe(events[1].id);
  });
  it("preserves IDs and timestamps on retries and honors Retry-After", async () => {
    vi.useFakeTimers();
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("{}", { status: 429, headers: { "Retry-After": "60" } }),
      )
      .mockResolvedValue(new Response("{}", { status: 202 }));
    const { c } = client(request);
    c.track("retry");
    await c.flush();
    c.setContext({ language: "cs-CZ", colorScheme: "dark" });
    await c.flush();
    expect(request).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 60001);
    await c.flush();
    expect(request.mock.calls[1][1].body).toBe(request.mock.calls[0][1].body);
  });
  it("opt-out clears queued events and reset changes installation identity", async () => {
    const { c, request } = client();
    const id = c.getInstallationId();
    c.track("discard");
    c.setOptOut(true);
    c.track("ignored");
    await c.flush();
    expect(request).not.toHaveBeenCalled();
    expect(c.getInstallationId()).toBeNull();
    c.setOptOut(false);
    expect(c.getInstallationId()).not.toBe(id);
    c.identify("old");
    c.reset();
    c.track("new");
    await c.flush();
    expect(
      JSON.parse(request.mock.calls[0][1]!.body as string).events[0].customerId,
    ).toBeUndefined();
  });
  it("caps request size and never duplicates sends during concurrent flushes", async () => {
    const request = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response("{}", { status: 202 }),
    );
    const { c } = client(request);
    for (let i = 0; i < 8; i++)
      c.track(
        "large",
        Object.fromEntries(
          Array.from({ length: 32 }, (_, n) => ["p" + n, "x".repeat(1024)]),
        ),
      );
    await Promise.all([c.flush(), c.flush()]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(
      new TextEncoder().encode(request.mock.calls[0][1]!.body as string).length,
    ).toBeLessThan(256 * 1024);
  });
});

it("snapshots device context and applies updateable app overrides only to future events", async () => {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile", language: "cs-CZ" });
  vi.stubGlobal("screen", { width: 393, height: 852 });
  vi.stubGlobal("devicePixelRatio", 3);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { c, request } = client();
  c.track("system");
  c.setContext({ language: "en-US", colorScheme: "light" });
  c.track("override");
  vi.stubGlobal("screen", { width: 852, height: 393 });
  c.setContext({});
  c.track("reset");
  await c.flush();
  const events = JSON.parse(request.mock.calls[0][1]!.body as string).events;
  expect(events[0]).toMatchObject({ deviceType: "phone", osName: "iOS", osVersion: "18.1", sdkVersion: SDK_VERSION,
    screenWidth: 393, screenHeight: 852, screenScale: 3, colorScheme: "dark", language: "cs-CZ" });
  expect(events[0].deviceModel).toBeUndefined();
  expect(events[1]).toMatchObject({ language: "en-US", colorScheme: "light", screenWidth: 393 });
  expect(events[2]).toMatchObject({ language: "cs-CZ", colorScheme: "dark", screenWidth: 852 });
  expect(() => c.setContext({ language: "en_US" })).toThrow("invalid_language");
});
it("keeps tracking when device APIs are absent or throw", async () => {
  vi.stubGlobal("navigator", undefined);
  vi.stubGlobal("screen", { get width() { throw Error(); }, height: -1 });
  vi.stubGlobal("matchMedia", () => { throw Error(); });
  vi.stubGlobal("devicePixelRatio", NaN);
  const { c, request } = client();
  c.track("headless");
  await c.flush();
  const e = JSON.parse(request.mock.calls[0][1]!.body as string).events[0];
  expect(e.sdkVersion).toBe(SDK_VERSION);
  expect(e.screenWidth).toBeUndefined();
  expect(e.screenHeight).toBeUndefined();
  expect(e.screenScale).toBeUndefined();
});
it.each([
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5, "tablet", "iOS"],
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 0, "desktop", "Windows"],
  ["Mozilla/5.0 (Linux; Android 10; K) Mobile", 0, "phone", "Android"],
])("collects device class without inventing frozen OS versions (%s)", async (ua, touches, type, os) => {
  vi.stubGlobal("navigator", { userAgent: ua, maxTouchPoints: touches });
  const { c, request } = client();
  c.track("device"); await c.flush();
  const e = JSON.parse(request.mock.calls[0][1]!.body as string).events[0];
  expect(e).toMatchObject({ deviceType: type, osName: os });
  expect(e.osVersion).toBeUndefined();
});
it("restores legacy persisted events unchanged beside new events", async () => {
  const prefix = "totono.analytics.upgrade";
  const legacy = { id: crypto.randomUUID(), timestamp: new Date().toISOString(), name: "old", installationId: "i",
    sessionId: "s", environment: "production", platform: "web", appVersion: "1", properties: {} };
  const values = new Map([[prefix + ".queue", JSON.stringify([legacy])]]);
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k) } as unknown as Storage;
  const request = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response("{}", { status: 202 }));
  const c = new TotonoAnalytics({ key: "key", namespace: "upgrade", storage, fetch: request });
  clients.push(c);
  c.track("new"); await c.flush();
  const events = JSON.parse(request.mock.calls[0][1]!.body as string).events;
  expect(events[0]).toEqual(legacy);
  expect(events[1].sdkVersion).toBe(SDK_VERSION);
});

describe("traffic source and account", () => {
  function page(referrer: string, address = "https://app.example.com/start") {
    vi.stubGlobal("document", { referrer });
    vi.stubGlobal("location", new URL(address));
  }
  async function sent(options: Partial<ConstructorParameters<typeof TotonoAnalytics>[0]> = {}) {
    const request = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response("{}", { status: 202 }));
    const c = new TotonoAnalytics({ key: "source", fetch: request, ...options });
    clients.push(c);
    c.track("landed");
    await c.flush();
    return JSON.parse(request.mock.calls[0][1]!.body as string).events[0];
  }
  it("records the linking host and campaign tags without the full address", async () => {
    page("https://www.google.com/search?q=private", "https://app.example.com/start?utm_source=News+letter&utm_medium=email&utm_campaign=autumn&token=secret");
    const e = await sent();
    expect(e).toMatchObject({ referrerHost: "www.google.com", utmSource: "News letter", utmMedium: "email", utmCampaign: "autumn" });
    expect(JSON.stringify(e)).not.toMatch(/private|secret|start/);
  });
  it.each([
    ["", ""],
    ["https://app.example.com/other", undefined],
    ["https://www.example.com/", undefined],
    ["https://notexample.com/", "notexample.com"],
    ["android-app://com.google.android.gm/", "com.google.android.gm"],
    ["not an address", undefined],
  ])("separates direct, internal, and external arrivals (%s)", async (referrer, expected) => {
    page(referrer);
    expect((await sent()).referrerHost).toBe(expected);
  });
  it("drops tags holding email addresses, control characters, or oversized text", async () => {
    page("", `https://app.example.com/?utm_source=eva%40example.com&utm_medium=a%00b&utm_campaign=${"x".repeat(201)}`);
    const e = await sent();
    expect([e.utmSource, e.utmMedium, e.utmCampaign]).toEqual([undefined, undefined, undefined]);
  });
  it("lets the app replace or disable the source", async () => {
    page("https://google.com/");
    expect((await sent({ source: false })).referrerHost).toBeUndefined();
    const e = await sent({ source: { utmSource: "partner" } });
    expect(e.utmSource).toBe("partner");
    expect(e.referrerHost).toBeUndefined();
    expect(() => new TotonoAnalytics({ key: "source", source: { referrerHost: "https://google.com/" } })).toThrow("invalid_source");
  });
  it("applies the account to future events and clears both on reset", async () => {
    page("https://google.com/");
    const { c, request } = client();
    c.track("before");
    c.setAccount("account-1");
    c.track("account");
    c.setAccount(null);
    c.track("cleared");
    c.setAccount("account-1");
    c.reset();
    c.track("reset");
    await c.flush();
    const events = JSON.parse(request.mock.calls[0][1]!.body as string).events;
    expect(events.map((e: { accountId?: string }) => e.accountId)).toEqual([undefined, "account-1", undefined, undefined]);
    expect(events.map((e: { referrerHost?: string }) => e.referrerHost)).toEqual(["google.com", "google.com", "google.com", undefined]);
    expect(() => c.setAccount("")).toThrow("invalid_identifier");
  });
  it("keeps the source but not the account when tracking starts after consent", async () => {
    page("https://google.com/");
    const { c, request } = client();
    c.setAccount("account-1");
    c.setOptOut(true);
    c.setOptOut(false);
    c.track("consented");
    await c.flush();
    const e = JSON.parse(request.mock.calls[0][1]!.body as string).events[0];
    expect(e.referrerHost).toBe("google.com");
    expect(e.accountId).toBeUndefined();
  });
});
