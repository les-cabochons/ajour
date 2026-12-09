import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AjourEvent } from "../../../../packages/wide-events/catalog.ts";
import { createRecordingSink } from "../../../../packages/wide-events/sinks.ts";
import { createApiEvents } from "../events.ts";
import { AjourChrome } from "./ajour-chrome.ts";

/**
 * The shutdown proof for Ajour's Chrome window (ADR 0032), with real Chrome
 * on Windows. Opt-in, since it opens Chrome windows on the desktop:
 *
 *   AJOUR_REAL_CHROME=1 npx vitest run src/agent-runner/ajour-chrome-real.test.ts
 *
 * Playwright runs Chrome from the local API's own process, so the processes
 * to look for are Chrome's: the browser and every process under it.
 */
const enabled =
  process.platform === "win32" && process.env.AJOUR_REAL_CHROME === "1";

interface ProcessRow {
  ProcessId: number;
  ParentProcessId: number;
  Name: string;
  CommandLine: string | null;
}

function processes(): ProcessRow[] {
  const out = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(out) as ProcessRow[];
}

/** Chrome's processes for this profile: the ones naming it, and all under them. */
function chromeProcesses(profile: string): ProcessRow[] {
  const all = processes();
  const found = new Map<number, ProcessRow>();
  for (const row of all)
    if (row.CommandLine?.toLowerCase().includes(profile.toLowerCase()))
      found.set(row.ProcessId, row);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of all)
      if (!found.has(row.ProcessId) && found.has(row.ParentProcessId)) {
        found.set(row.ProcessId, row);
        grew = true;
      }
  }
  return [...found.values()];
}

async function waitForGone(pids: number[], ms = 10_000): Promise<number[]> {
  const deadline = Date.now() + ms;
  for (;;) {
    const alive = new Set(processes().map((row) => row.ProcessId));
    const left = pids.filter((pid) => alive.has(pid));
    if (left.length === 0 || Date.now() > deadline) return left;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

function profileFolder() {
  const folder = mkdtempSync(path.join(os.tmpdir(), "ajour-chrome-proof-"));
  cleanups.push(() => {
    for (const row of chromeProcesses(folder))
      try {
        process.kill(row.ProcessId);
      } catch {
        // Already gone.
      }
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  return folder;
}

describe.skipIf(!enabled)("Ajour's Chrome with real Chrome on Windows", () => {
  it("leaves no Chrome process once Ajour shuts it down", async () => {
    const profile = profileFolder();
    const sink = createRecordingSink<AjourEvent>();
    const chrome = new AjourChrome({
      profileDirectory: profile,
      events: createApiEvents({ sink, userDataPath: profile }),
    });
    const context = await chrome.context();
    await context.newPage();
    expect(await chrome.open()).toBe("shown");
    const running = chromeProcesses(profile);
    expect(running.some((row) => row.Name === "chrome.exe")).toBe(true);

    await chrome.shutdown();

    expect(await waitForGone(running.map((row) => row.ProcessId))).toEqual([]);
    expect(chromeProcesses(profile)).toEqual([]);
    expect(
      sink.events.find((event) => event.name === "agent.browser"),
    ).toMatchObject({ agent_browser: { close_reason: "shutdown" } });
  }, 60_000);

  it("closes Chrome when the process that started it exits without shutting it down", async () => {
    const profile = profileFolder();
    const { pids } = await chromeFromChild(profile, "exit");
    expect(await waitForGone(pids)).toEqual([]);
  }, 60_000);

  // A hard kill runs no exit handler. Chrome still ends: Playwright drives
  // it over a pipe (--remote-debugging-pipe), and Chrome quits when the pipe
  // closes with the process that held it.
  it("closes Chrome when the process that started it is killed", async () => {
    const profile = profileFolder();
    const { pids } = await chromeFromChild(profile, "kill");
    expect(await waitForGone(pids)).toEqual([]);
  }, 60_000);
});

/**
 * Starts Chrome as `launchChrome` does, from a child Node process, then ends
 * that process: with `process.exit` ("exit") or with TerminateProcess
 * ("kill"). Returns Chrome's processes as they were before.
 */
async function chromeFromChild(profile: string, end: "exit" | "kill") {
  const require = createRequire(import.meta.url);
  const playwrightCore = createRequire(
    require.resolve("@playwright/mcp"),
  ).resolve("playwright-core");
  const script = path.join(profile, "..", `${path.basename(profile)}.cjs`);
  writeFileSync(
    script,
    `const { chromium } = require(${JSON.stringify(playwrightCore)});
chromium.launchPersistentContext(${JSON.stringify(profile)}, {
  channel: "chrome", headless: false, viewport: null,
  handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
}).then(async (context) => {
  await context.newPage();
  process.stdout.write("ready\\n");
  process.stdin.once("data", () => process.exit(0));
});
`,
  );
  cleanups.push(() => rmSync(script, { force: true }));
  const child = spawn(process.execPath, [script], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("ready")) resolve();
    });
    child.once("exit", (code) => reject(new Error(`exited with ${code}`)));
  });
  const pids = chromeProcesses(profile).map((row) => row.ProcessId);
  expect(pids.length).toBeGreaterThan(0);
  const exited = new Promise((resolve) => child.once("exit", resolve));
  if (end === "exit") child.stdin.write("quit\n");
  else
    execFileSync("taskkill", ["/F", "/PID", String(child.pid)], {
      stdio: "ignore",
    });
  await exited;
  return { pids };
}
