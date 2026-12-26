# Totono Analytics for JavaScript

Install from npm:

```sh
npm install @totono/analytics
```

The npm package includes compiled JavaScript and TypeScript declarations.

```js
import { TotonoAnalytics } from '@totono/analytics';
const analytics = new TotonoAnalytics({
  key: 'YOUR_INGESTION_KEY',
  namespace: 'YOUR_PROJECT_ID',
  appVersion: '1.0',
  environment: 'test' // Switch to production when ready.
});
analytics.track('app.opened', { source: 'website' });
analytics.identify('opaque-customer-id');
analytics.track('checkout.started', { amount: 12 });
await analytics.flush();
```

The SDK sends events to Totono automatically. The public, write-only project key can be embedded in your app. Add the website's exact origin to the project's allowed origins. The client uses random installation IDs in localStorage, a new session per instance, explicit events, bounded persistent queues, batching, and retries. Use a stable namespace unique to the project on this origin. When localStorage is unavailable, tracking continues in memory. Calling `identify` affects future events only; identity is not persisted across client instances.

`reset()` clears customer identity and generates a new installation and session. `setOptOut(true)` stops tracking and clears queued events and identity; the preference persists on this device. `setOptOut(false)` resumes with a new anonymous identity. `getInstallationId()` returns the local installation ID for a user's deletion request, or null while opted out. `dispose()` stops the flush timer; await `flush()` before disposal if pending events should be sent. An already transmitted request cannot be withdrawn by opt-out.

Production data is the default. To defer all collection until the user's preference is known, call `setOptOut(true)` before any `track` calls, then opt in when appropriate. Do not put personal information in properties. Optional `storage`, `fetch`, and `flushIntervalMs` options support host integration and testing.

## Device and environment context (0.2.0)

The 0.2.0 source requires a collector that accepts optional environment metadata. Deploy the compatible API before publishing/installing the new SDK; the existing 0.1.0 server rejects unknown fields.

Each `track()` snapshots device class (`phone`, `tablet`, `desktop`, `unknown`), best-effort OS name/exposed iOS version, the SDK release version, preferred browser BCP 47 language, system light/dark preference, and available screen dimensions/scale. `appVersion` remains caller-supplied. Screen width/height use CSS pixels for the full screen, not viewport size; `screenScale` is `devicePixelRatio` (physical-pixel ratio). Missing or blocked APIs are omitted. Models are not probed, and frozen desktop/Android OS versions are omitted. User-agent results can be reduced or spoofed.

Pass the active app preferences initially or update them for future events:

```ts
const analytics = new TotonoAnalytics({
  key: 'YOUR_INGESTION_KEY',
  context: { language: 'cs-CZ', colorScheme: 'dark' }
});
analytics.setContext({ language: 'en-US', colorScheme: 'light' });
analytics.setContext({}); // Restore browser/system defaults.
```

`AnalyticsContext` is exported as a TypeScript type. `setContext` replaces all overrides and validates them before changing state; invalid language/appearance throws a technical error. Language tags are canonicalized. Changes do not alter queued events. Queues from older SDKs remain valid without metadata. Retries preserve the full captured payload. Opt-out prevents tracking and clears pending events. No automatic events or additional device identifiers are introduced.

Country is added by the collector using its trusted load balancer's upload-time IP country estimate, if enabled. The SDK neither collects IPs nor substitutes locale region for country. Country can remain unknown and can reflect VPNs/proxies.

## Traffic source and account (0.4.0)

Requires a collector that accepts these fields. An older collector rejects them and the events are lost.

When the client is created it reads the host of the linking site and the `utm_source`, `utm_medium` and `utm_campaign` tags of the current page. Later events from the same client carry these values. Full addresses, paths and other parameters are never sent, and tags containing `@` are dropped. Links within your own site are ignored. A visit without a referrer is recorded as direct.

Create the client on the landing page, before your router changes the address. Override or disable the source with an option:

```js
new TotonoAnalytics({ key: 'YOUR_INGESTION_KEY', source: false }); // Collect no source.
new TotonoAnalytics({ key: 'YOUR_INGESTION_KEY', source: { utmSource: 'partner' } });
```

Tell Totono which customer account the user belongs to with an opaque ID, never a name or email:

```js
analytics.setAccount('opaque-account-id');
analytics.setAccount(null); // The user left the account.
```

The account applies to future events and is not persisted. `reset()` clears the account and the source. `setOptOut(true)` clears the account. `TrafficSource` is exported as a TypeScript type.

## Page speed and time in use (0.4.0)

Call `measurePage` on every page view to measure that page. Nothing is measured until you do.

```ts
analytics.track("page.viewed", { page: "/boards" });
analytics.measurePage("/boards");
```

Call `measurePage(null)` when the visitor moves to a page you do not measure. Otherwise the time there
counts towards the last page.

When the page is left or hidden, the SDK sends one `page.measured` event with what the browser could measure:

| Field | Meaning |
| --- | --- |
| `loadMs` | Until the largest content showed. Only for the page the document was opened on, and only when it opened in front |
| `reactMs` | The slowest response to a click, tap or key press, from 40 ms |
| `layoutShift` | How much the page moved by itself (cumulative layout shift) |
| `activeSeconds` | How long the page was open and visible. What people do on it is not recorded |

A page that is hidden and shown again sends what was measured since in another event. These events do not count
as activity in Totono. Each project chooses under Settings → Data collected whether they are stored.
Time in use is off until someone turns it on. Safari and Firefox leave out what they do not support.

## Development

```sh
npm ci
npm test
npm run build
```

The GitHub CI workflow runs tests and builds on pushes and pull requests. No credentials are required for the unit tests.

The build/test pre-step generates `src/version.ts` from the release version in `package.json`; update the package version and lockfile together before release.
