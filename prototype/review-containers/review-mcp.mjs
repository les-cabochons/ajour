#!/usr/bin/env node
// Prototype: the MCP tools a review agent on the host uses to run the pull
// request's code in its review container. The agent itself never runs in
// the sandbox; only these commands do. No dependencies: newline-delimited
// JSON-RPC over stdio, as MCP's stdio transport defines it.
// `wsl.exe --exec` matters: without it the distribution's shell re-splits
// the arguments and their quoting is lost.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const DISTRO = process.env.REVIEW_DISTRO ?? "ajour-review-proto";
const CONTAINER = process.env.REVIEW_CONTAINER ?? "review-1";
const MAX_OUTPUT = 30_000;

const tools = [
  {
    name: "run",
    description:
      "Run a shell command in the review container, a sandbox holding a copy of the pull request at /work. " +
      "Use it to install dependencies, build, and run tests. Allowed hosts: package registries, toolchain downloads, GitHub. " +
      "The container is thrown away after the review.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command, run with sh in /work." },
        timeout_seconds: { type: "number", description: "Default 600." },
      },
      required: ["command"],
    },
  },
  {
    name: "write_file",
    description: "Write a file in the review container under /work, for example a scratch test. Never pushed anywhere.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to /work." },
        content: { type: "string" },
      },
      required: ["path", "content"],
    },
  },
];

function podmanExec(args, { input, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn("wsl.exe", ["-d", DISTRO, "--exec", "podman", "exec", "-i", "-w", "/work", CONTAINER, ...args], {
      windowsHide: true,
    });
    let out = "";
    const add = (chunk) => {
      if (out.length < MAX_OUTPUT * 2) out += chunk.toString("utf8");
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
    child.stdin.end(input ?? "");
  });
}

function trim(text) {
  if (text.length <= MAX_OUTPUT) return text;
  return `[first ${text.length - MAX_OUTPUT} characters cut]\n` + text.slice(-MAX_OUTPUT);
}

async function callTool(name, args) {
  if (name === "run") {
    const timeoutMs = Math.min(Number(args.timeout_seconds ?? 600), 1800) * 1000;
    const { code, out } = await podmanExec(["sh", "-c", String(args.command)], { timeoutMs });
    return { text: `exit code: ${code}\n${trim(out)}`, isError: false };
  }
  if (name === "write_file") {
    const path = String(args.path);
    if (path.startsWith("/") || path.split("/").includes("..")) {
      return { text: "path must be relative to /work, without ..", isError: true };
    }
    const { code, out } = await podmanExec(["sh", "-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "sh", path], {
      input: String(args.content),
      timeoutMs: 60_000,
    });
    return { text: code === 0 ? `wrote /work/${path}` : `failed: ${out}`, isError: code !== 0 };
  }
  return { text: `unknown tool ${name}`, isError: true };
}

const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return; // notifications
  try {
    if (msg.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "ajour-review-sandbox", version: "0.0.1" },
        },
      });
    } else if (msg.method === "tools/list") {
      send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
    } else if (msg.method === "tools/call") {
      const { text, isError } = await callTool(msg.params.name, msg.params.arguments ?? {});
      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text }], isError } });
    } else if (msg.method === "ping") {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    } else {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `no method ${msg.method}` } });
    }
  } catch (error) {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(error) } });
  }
});
