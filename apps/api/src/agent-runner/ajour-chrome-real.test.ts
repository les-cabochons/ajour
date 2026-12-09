import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AjourEvent } from "../../../../packages/wide-events/catalog.ts";
import { createRecordingSink } from "../../../../packages/wide-events/sinks.ts";
import { createApiEvents } from "../events.ts";
import { AjourChrome } from "./ajour-chrome.ts";
import { isChromeInstalled } from "./chrome.ts";

/**
 * The shutdown proof for Ajour's Chrome window (ADR 0032), with real Chrome
 * on Windows and macOS. Opt-in, since it opens Chrome windows on the
 * desktop; CI's Windows unit tests and macOS checks run it:
 *
 *   AJOUR_REAL_CHROME=1 npx vitest run src/agent-runner/ajour-chrome-real.test.ts
 *
 * Playwright runs Chrome from the local API's own process, so the processes
 * to look for are Chrome's: the browser, its helpers and crash handler,
 * which name the profile folder (`--user-data-dir`, `--database`), and
 * every process under them. With the variable set, a computer without
 * Chrome fails here instead of skipping the proof.
 */
const enabled = process.env.AJOUR_REAL_CHROME === "1";

interface ProcessRow {
  pid: number;
  parentPid: number;
  /** Its executable's name, such as `chrome.exe` or `Google Chrome`. */
  name: string;
  commandLine: string;
}

/** Every process, from Windows' process table or `ps`. */
function processes(): ProcessRow[] {
  if (process.platform === "win32") {
    const out = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    return (
      JSON.parse(out) as {
        ProcessId: number;
        ParentProcessId: number;
        Name: string;
        CommandLine: string | null;
      }[]
    ).map((row) => ({
      pid: row.ProcessId,
      parentPid: row.ParentProcessId,
      name: row.Name,
      commandLine: row.CommandLine ?? "",
    }));
  }
  // `ww`: whole command lines, however long Chrome's are.
  const out = execFileSync("ps", ["-axww", "-o", "pid=,ppid=,command="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map(([, pid, parentPid, commandLine]) => ({
      pid: Number(pid),
      parentPid: Number(parentPid),
      name: /\/([^/]+?)(?:\s+--|$)/.exec(commandLine!)?.[1] ?? "",
      commandLine: commandLine!,
    }));
}

/**
 * The spellings of the profile folder a command line can carry: as given,
 * and resolved, since macOS's temp folder is a link into /private and
 * Windows' can be a short 8.3 name.
 */
function profileSpellings(profile: string): string[] {
  const spellings = new Set([profile]);
  try {
    spellings.add(realpathSync.native(profile));
  } catch {
    // Already removed.
  }
  return [...spellings].map((spelling) =>
    process.platform === "win32" ? spelling.toLowerCase() : spelling,
  );
}

/** Chrome's processes for this profile: the ones naming it, and all under them. */
function chromeProcesses(profile: string): ProcessRow[] {
  const spellings = profileSpellings(profile);
  const all = processes();
  const found = new Map<number, ProcessRow>();
  for (const row of all) {
    const commandLine =
      process.platform === "win32"
        ? row.commandLine.toLowerCase()
        : row.commandLine;
    if (spellings.some((spelling) => commandLine.includes(spelling)))
      found.set(row.pid, row);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of all)
      if (!found.has(row.pid) && found.has(row.parentPid)) {
        found.set(row.pid, row);
        grew = true;
      }
  }
  return [...found.values()];
}

/** Chrome's own browser process, as opposed to its helpers. */
function isChromeBrowser(row: ProcessRow): boolean {
  return process.platform === "win32"
    ? row.name.toLowerCase() === "chrome.exe" &&
        !row.commandLine.includes("--type=")
    : row.commandLine.includes("--user-data-dir=") &&
        !row.commandLine.includes("--type=");
}

async function waitForGone(pids: number[], ms = 15_000): Promise<number[]> {
  const deadline = Date.now() + ms;
  for (;;) {
    const alive = new Set(processes().map((row) => row.pid));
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
        process.kill(row.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  return folder;
}

describe.skipIf(!enabled)("Ajour's Chrome with real Chrome", () => {
  it("finds Google Chrome, which the proof needs", async () => {
    expect(await isChromeInstalled()).toBe(true);
  });

  it("leaves no Chrome process once Ajour shuts it down", async () => {
    const profile = profileFolder();
    const sink = createRecordingSink<AjourEvent>();
    const chrome = new AjourChrome({
      profileDirectory: profile,
      events: createApiEvents({ sink, userDataPath: profile }),
    });
    const context = await chrome.context();
    await context.newPage();
    expect(await chrome.open()).toEqual({ started: false });
    const running = chromeProcesses(profile);
    expect(running.filter(isChromeBrowser)).toHaveLength(1);
    // Its helpers too, such as the renderer of the page it opened.
    expect(running.length).toBeGreaterThan(1);

    await chrome.shutdown();

    expect(await waitForGone(running.map((row) => row.pid))).toEqual([]);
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

  // A hard kill (TerminateProcess, SIGKILL) runs no exit handler. Chrome
  // still ends: Playwright drives it over a pipe (--remote-debugging-pipe),
  // and Chrome quits when the pipe closes with the process that held it.
  it("closes Chrome when the process that started it is killed", async () => {
    const profile = profileFolder();
    const { pids } = await chromeFromChild(profile, "kill");
    expect(await waitForGone(pids)).toEqual([]);
  }, 60_000);
});

/**
 * Starts Chrome as `launchChrome` does, from a child Node process, then ends
 * that process: with `process.exit` ("exit") or with TerminateProcess or
 * SIGKILL ("kill"). Returns Chrome's processes as they were before.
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
  const running = chromeProcesses(profile);
  expect(running.filter(isChromeBrowser)).toHaveLength(1);
  const pids = running.map((row) => row.pid);
  const exited = new Promise((resolve) => child.once("exit", resolve));
  if (end === "exit") child.stdin.write("quit\n");
  else if (process.platform === "win32")
    execFileSync("taskkill", ["/F", "/PID", String(child.pid)], {
      stdio: "ignore",
    });
  else child.kill("SIGKILL");
  await exited;
  return { pids };
}
