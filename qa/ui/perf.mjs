// Measures the renderer on the large seeded workspace (600 backlog items in
// 10 specs, 1,800 entries): cold load, a Start click, a store write on the
// Backlog page, the same grouped by spec, the same on a spec's page with its
// Items tab open, pointing at a sidebar Needs you row, and the work per
// second while a timer runs. Run it on the base branch and on the change,
// with `just ui-perf`, and compare the two: the dev server serves unbundled
// modules and React's development build, so the absolute numbers sit well
// above the production figures in docs/agents/code-standards.md. Medians of
// `RUNS` runs; compare runs on the same machine, with nothing else running.
import { chromium } from "playwright";
import { emptyPluginsOverview, seedScript } from "./seed.mjs";
import { BASE_URL, ensureServer } from "./server.mjs";

const RUNS = Number(process.env.AJOUR_PERF_RUNS ?? 5);
const TIMER_SAMPLE_MS = 5000;
// `on` or `off`: the page gets the desktop bridge's logging switch, so the
// renderer forwards its events as on desktop with logging on (#440), to a
// bridge that only clones each batch, as IPC does. Unset, the page is the
// plain web build, which has no bridge. With logging on, the run fails when
// no batch ever reached the stand-in: a renderer that sends nothing would
// measure the cost of logging as zero.
const LOGGING = process.env.AJOUR_PERF_LOGGING;
const loggingScript = `(() => {
  window.ajourDesktop = {
    forwardWideEvents: (batch) => {
      structuredClone(batch);
      void window.__perfBatchSent?.();
    },
    onWideEventsForwarding: (callback) => {
      callback(${LOGGING === "on"});
      return () => {};
    },
  };
})()`;

let batchesSent = 0;

const stopServer = await ensureServer();
const browser = await chromium.launch();

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const fmt = (ms) => `${ms.toFixed(1)} ms`;

async function newContext(seed) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.route("**/api/plugins", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify(emptyPluginsOverview),
    }),
  );
  if (LOGGING) {
    await context.exposeFunction("__perfBatchSent", () => {
      batchesSent += 1;
    });
    await context.addInitScript(loggingScript);
  }
  await context.addInitScript(seedScript({ large: true, ...seed }));
  return context;
}

// Two animation frames after an action: the browser has laid out and painted
// the result, so the page's own clock measures what the user waited for.
const settle = `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now()))))`;

async function measureColdLoad(route) {
  const values = [];
  for (let run = 0; run < RUNS; run += 1) {
    const context = await newContext({ running: false });
    const page = await context.newPage();
    await page.goto(BASE_URL + route, { waitUntil: "commit" });
    // The seeded "Atlas platform" rows are on screen: the page has rendered.
    const rendered = await page.waitForFunction(
      () =>
        document
          .querySelector("main")
          ?.textContent?.includes("Atlas platform") && performance.now(),
      null,
      { timeout: 30_000 },
    );
    // Capture readiness in the page, without a second driver round trip.
    const ms = await rendered.jsonValue();
    const navigation = await page.evaluate(
      () => performance.getEntriesByType("navigation")[0]?.responseEnd ?? 0,
    );
    values.push(ms - navigation);
    await context.close();
  }
  return median(values);
}

async function measureAction(route, action, seed = {}, prepare) {
  const values = [];
  for (let run = 0; run < RUNS; run += 1) {
    const context = await newContext(seed);
    const page = await context.newPage();
    await page.goto(BASE_URL + route, { waitUntil: "networkidle" });
    if (prepare) await prepare(page);
    await page.waitForTimeout(500);
    values.push(await page.evaluate(action));
    await context.close();
  }
  return median(values);
}

async function measureTimerSample() {
  const context = await newContext({});
  const page = await context.newPage();
  await page.goto(BASE_URL + "/time/today", { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);
  const client = await context.newCDPSession(page);
  await client.send("Performance.enable");
  const read = async () =>
    Object.fromEntries(
      (await client.send("Performance.getMetrics")).metrics.map((m) => [
        m.name,
        m.value,
      ]),
    );
  const before = await read();
  await page.waitForTimeout(TIMER_SAMPLE_MS);
  const after = await read();
  await context.close();
  // CDP timestamps measure the actual interval, including driver delays.
  const elapsedSeconds = after.Timestamp - before.Timestamp;
  const perSecond = (name) =>
    ((after[name] - before[name]) * 1000) / elapsedSeconds;
  return {
    task: perSecond("TaskDuration"),
    script: perSecond("ScriptDuration"),
    layout: perSecond("LayoutDuration"),
    style: perSecond("RecalcStyleDuration"),
  };
}

// Timer work has the same median-of-runs contract as the action measurements.
async function measureTimerRenderer() {
  const samples = [];
  for (let run = 0; run < RUNS; run += 1)
    samples.push(await measureTimerSample());
  return Object.fromEntries(
    ["task", "script", "layout", "style"].map((name) => [
      name,
      median(samples.map((sample) => sample[name])),
    ]),
  );
}

const coldLoad = await measureColdLoad("/time/today");
const startClick = await measureAction(
  "/time/today",
  `(async () => {
  const button = document.querySelector('button[aria-label="Start"]');
  await new Promise(requestAnimationFrame);
  const started = performance.now();
  button.click();
  const done = await ${settle};
  return done - started;
})()`,
  { running: false },
);
const storeWrite = await measureAction(
  "/backlog",
  `(async () => {
  const { localStore } = await import("/src/lib/local-store.ts");
  await new Promise(requestAnimationFrame);
  const started = performance.now();
  localStore.snoozeWorkItem("big-0", Date.now() + 3600000);
  const done = await ${settle};
  return done - started;
})()`,
);
// The same write with the list grouped by spec (#1075): 10 spec headers
// over their trees.
const storeWriteBySpec = await measureAction(
  "/backlog",
  `(async () => {
  const { localStore } = await import("/src/lib/local-store.ts");
  await new Promise(requestAnimationFrame);
  const started = performance.now();
  localStore.snoozeWorkItem("big-1", Date.now() + 3600000);
  const done = await ${settle};
  return done - started;
})()`,
  { backlogGrouping: "spec" },
);
// The same write on the first spec's page with its Items tab open (#1080):
// its 59 items in blocking order, with their subitems.
const storeWriteSpecPage = await measureAction(
  "/backlog/big-0",
  `(async () => {
  const { localStore } = await import("/src/lib/local-store.ts");
  await new Promise(requestAnimationFrame);
  const started = performance.now();
  localStore.snoozeWorkItem("big-1", Date.now() + 3600000);
  const done = await ${settle};
  return done - started;
})()`,
  {},
  async (page) => {
    await page.getByRole("tab", { name: /^Items/ }).click();
    await page.locator(".backlog-spec-items-row").first().waitFor();
  },
);
// Pointing at the sidebar's first Needs you row mounts its Reply (#1083):
// the only cost the action adds, as the rows at rest carry none. The
// Backlog page still runs long tasks a second after it loads, so this waits
// for one quiet second first, or it would measure them instead.
const needsYouHover = await measureAction(
  "/backlog",
  `(async () => {
  await new Promise((resolve) => {
    let quiet = setTimeout(resolve, 1000);
    new PerformanceObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(resolve, 1000);
    }).observe({ type: "longtask" });
    setTimeout(resolve, 10000);
  });
  const row = document.querySelector(".sidebar-needs-you-row");
  await new Promise(requestAnimationFrame);
  const started = performance.now();
  row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  const done = await ${settle};
  return done - started;
})()`,
);
const timer = await measureTimerRenderer();

await browser.close();
stopServer();

if (LOGGING === "on" && batchesSent === 0) {
  console.error(
    "Logging is on, but no batch of events was sent through the stand-in bridge: the numbers below would not include the cost of logging.",
  );
  process.exit(1);
}

console.log(
  "Ajour performance on the large workspace (600 items, 1,800 entries), medians of",
  RUNS,
  "runs",
  LOGGING ? `, logging ${LOGGING} (${batchesSent} batches sent)` : "",
);
console.log(`  cold load, Time page until rows render:   ${fmt(coldLoad)}`);
console.log(`  Start click until painted:                ${fmt(startClick)}`);
console.log(`  store write on the Backlog page:          ${fmt(storeWrite)}`);
console.log(
  `  store write, Backlog grouped by spec:     ${fmt(storeWriteBySpec)}`,
);
console.log(
  `  store write, spec page with Items open:   ${fmt(storeWriteSpecPage)}`,
);
console.log(
  `  pointing at a sidebar Needs you row:      ${fmt(needsYouHover)}`,
);
console.log(
  `  renderer work per second, timer running:  ${fmt(timer.task)}  (script ${fmt(timer.script)}, style ${fmt(timer.style)}, layout ${fmt(timer.layout)})`,
);
console.log(
  "Compare with the same script on the base branch; a measurement over 10% worse blocks the change.",
);
