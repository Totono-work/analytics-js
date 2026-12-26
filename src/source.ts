/** Where a visit came from. Hosts and campaign tags only, never full addresses. */
export type TrafficSource = {
  /** Host of the linking site, such as `google.com`. An empty string is a direct visit. */
  referrerHost?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
};
const tags = [
  ["utmSource", "utm_source"],
  ["utmMedium", "utm_medium"],
  ["utmCampaign", "utm_campaign"],
] as const;

/** Drops tags that could hold an email address or cannot be stored. */
function tag(value: string | null | undefined): string | undefined {
  const text = value?.trim();
  return text && text.length <= 200 && !/[@\u0000-\u001f\u007f]/.test(text) ? text : undefined;
}
function host(value: string): string | undefined {
  const name = value.toLowerCase().replace(/\.$/, "");
  return name.length <= 253 && /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(name) ? name : undefined;
}
/** The same host, or one is a subdomain of the other. */
function related(a: string, b: string): boolean {
  const [x, y] = [a, b].map((name) => name.replace(/^www\./, ""));
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

/** Validates a source supplied by the app. */
export function explicitSource(value: TrafficSource): TrafficSource {
  const result: TrafficSource = {};
  if (value.referrerHost !== undefined) {
    const name = value.referrerHost === "" ? "" : host(value.referrerHost);
    if (name === undefined) throw Error("invalid_source");
    result.referrerHost = name;
  }
  for (const [key] of tags) {
    if (value[key] === undefined) continue;
    const text = tag(value[key]);
    if (!text) throw Error("invalid_source");
    result[key] = text;
  }
  return result;
}

/** Reads the current page's referrer host and campaign tags. Never throws. */
export function pageSource(): TrafficSource {
  const result: TrafficSource = {};
  try {
    const query = new URLSearchParams(globalThis.location?.search);
    for (const [key, name] of tags) {
      const text = tag(query.get(name));
      if (text) result[key] = text;
    }
  } catch { /* The address may be unavailable. */ }
  try {
    const referrer = globalThis.document?.referrer;
    if (referrer === "") result.referrerHost = "";
    else if (referrer) {
      const name = host(new URL(referrer).hostname);
      // Moving between the site's own pages is not a new arrival.
      if (name && !related(name, globalThis.location.hostname.toLowerCase())) result.referrerHost = name;
    }
  } catch { /* An unreadable referrer stays unknown. */ }
  return result;
}
