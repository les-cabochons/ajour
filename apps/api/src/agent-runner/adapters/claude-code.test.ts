import path from "node:path";
import { describe, expect, it } from "vitest";
import { claudeCodeAdapter } from "./claude-code.ts";

const TOKEN = "ajour_secret-token-value";
const PLAYWRIGHT = {
  command: "/app/node",
  args: ["/app/pw/cli.js", "--browser", "chrome"],
  env: { ELECTRON_RUN_AS_NODE: "1" },
};

describe("Claude Code adapter", () => {
  it("reads the version", () => {
    expect(claudeCodeAdapter.parseVersion("2.1.293 (Claude Code)\n")).toBe(
      "2.1.293",
    );
  });
});

describe("Claude Code conversation", () => {
  const conversation = claudeCodeAdapter.conversation!;
  const conversationInput = {
    executable: "/usr/local/bin/claude",
    workDirectory: "/tmp/conversation-1",
    prompt: "Review pull request pr-1.",
    ajourMcpUrl: "http://127.0.0.1:8787/mcp/ajour",
    model: "",
    baseEnv: { PATH: "/usr/bin" },
    token: TOKEN,
  };
  const line = (value: unknown) => JSON.stringify(value);
  const read = (value: unknown) =>
    conversation.createCodec(conversationInput).read(line(value));

  it("keeps stdin open for turns, streams partial text and loads only Ajour's server", () => {
    const { args, env, files } =
      conversation.buildInvocation(conversationInput);
    expect(args).toEqual(
      expect.arrayContaining([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--strict-mcp-config",
        "--allowedTools",
        "mcp__ajour",
      ]),
    );
    expect(args).not.toContain("mcp__playwright");
    expect(args).not.toContain("--resume");
    expect(args.join(" ")).not.toContain(TOKEN);
    expect(JSON.stringify(files)).not.toContain(TOKEN);
    expect(env.AJOUR_MCP_TOKEN).toBe(TOKEN);
    expect(Object.keys(JSON.parse(files["mcp.json"]!).mcpServers)).toEqual([
      "ajour",
    ]);
    expect(files["prompt.md"]).toBe("Review pull request pr-1.");
  });

  it("gives a task chat Ajour's server and the browser, and only their tools (#1015)", () => {
    const { args, env, files } = conversation.buildInvocation({
      ...conversationInput,
      playwright: PLAYWRIGHT,
    });
    const config = JSON.parse(files["mcp.json"]!);
    expect(Object.keys(config.mcpServers)).toEqual(["ajour", "playwright"]);
    expect(config.mcpServers.playwright).toEqual({
      type: "stdio",
      ...PLAYWRIGHT,
    });
    expect(config.mcpServers.ajour.headers.Authorization).toBe(
      "Bearer ${AJOUR_MCP_TOKEN}",
    );
    expect(args).toEqual(
      expect.arrayContaining([
        "--strict-mcp-config",
        "--allowedTools",
        "mcp__ajour",
        "mcp__playwright",
      ]),
    );
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    // A task chat can be continued, so its session is kept (#1016).
    expect(args).not.toContain("--no-session-persistence");
    expect(args).not.toContain("--bare");
    expect(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe("1");
    expect(args.join(" ")).not.toContain(TOKEN);
    expect(JSON.stringify(files)).not.toContain(TOKEN);
  });

  it("reaches Ajour's Chrome window over HTTP with the token from the environment (ADR 0032)", () => {
    const ajourChrome = { url: "http://127.0.0.1:8787/mcp/browser" };
    const { files } = conversation.buildInvocation({
      ...conversationInput,
      playwright: ajourChrome,
    });
    expect(JSON.parse(files["mcp.json"]!).mcpServers.playwright).toEqual({
      type: "http",
      url: ajourChrome.url,
      headers: { Authorization: "Bearer ${AJOUR_MCP_TOKEN}" },
    });
    expect(JSON.stringify(files)).not.toContain(TOKEN);
  });

  it("reads a clone's worktree with its read-only file tools only, and nothing without one", () => {
    const without = conversation.buildInvocation(conversationInput).args;
    expect(without[without.indexOf("--tools") + 1]).toBe("");
    expect(without).not.toContain("--add-dir");

    const { args } = conversation.buildInvocation({
      ...conversationInput,
      readRoot: "/cache/worktrees/0123456789abcdef",
    });
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");
    expect(args[args.indexOf("--add-dir") + 1]).toBe(
      "/cache/worktrees/0123456789abcdef",
    );
    // dontAsk refuses whatever isn't allowed: no write, no shell, no read elsewhere.
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("mcp__ajour");
    expect(conversation.readsFiles).toBe(true);
  });

  it("allows reads of a WSL worktree by name, since Claude Code refuses a network folder otherwise", () => {
    const root = String.raw`\\wsl.localhost\Ubuntu\home\alex\.cache\ajour\deck-worktrees\0123`;
    const { args } = conversation.buildInvocation({
      ...conversationInput,
      readRoot: root,
    });
    expect(args[args.indexOf("--add-dir") + 1]).toBe(root);
    const allowed = args.slice(
      args.indexOf("--allowedTools") + 1,
      args.indexOf("--permission-mode"),
    );
    expect(allowed).toEqual([
      "mcp__ajour",
      "Read(//wsl.localhost/Ubuntu/home/alex/.cache/ajour/deck-worktrees/0123/**)",
    ]);
  });

  it("resumes an earlier conversation by its session ID", () => {
    expect(
      conversation.buildInvocation({ ...conversationInput, resume: "s-1" })
        .args,
    ).toEqual(expect.arrayContaining(["--resume", "s-1"]));
  });

  it("sends a turn as one user message and an interrupt as a control request", () => {
    const codec = conversation.createCodec(conversationInput);
    expect(codec.open()).toEqual([]);
    const [turn] = codec.sendTurn("Explain this.");
    expect(JSON.parse(turn!)).toMatchObject({
      type: "user",
      message: { role: "user", content: "Explain this." },
    });
    const [interrupt] = codec.interrupt();
    expect(JSON.parse(interrupt!)).toMatchObject({
      type: "control_request",
      request: { subtype: "interrupt" },
    });
  });

  it("sends a turn's images as image blocks before its text", () => {
    expect(conversation.images).toBe("message");
    const codec = conversation.createCodec(conversationInput);
    const [turn] = codec.sendTurn("Fill my week from this.", [
      { mediaType: "image/png", data: "iVBORw0KGgo=" },
      { mediaType: "image/jpeg", data: "/9j/4AAQ" },
    ]);
    expect(JSON.parse(turn!).message).toEqual({
      role: "user",
      content: [
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "iVBORw0KGgo=",
          },
        },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/jpeg",
            data: "/9j/4AAQ",
          },
        },
        { type: "text", text: "Fill my week from this." },
      ],
    });
  });

  it("reads the session, text deltas, tool calls and each turn's end", () => {
    expect(
      read({
        type: "system",
        subtype: "init",
        session_id: "s-1",
        mcp_servers: [{ name: "ajour", status: "connected" }],
      }).events,
    ).toEqual([{ kind: "session", id: "s-1" }]);
    expect(
      read({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Hel" },
        },
      }).events,
    ).toEqual([{ kind: "text", text: "Hel" }]);
    // The complete message repeats the text it streamed.
    expect(
      read({
        type: "assistant",
        message: { content: [{ type: "text", text: "Hello" }] },
      }).events,
    ).toEqual([]);
    expect(
      read({
        type: "assistant",
        message: { content: [{ type: "tool_use", name: "mcp__ajour__x" }] },
      }).events,
    ).toEqual([{ kind: "tool-call" }]);
    expect(
      read({ type: "result", subtype: "success", is_error: false }).events,
    ).toEqual([{ kind: "turn-done" }]);
    expect(
      read({
        type: "result",
        subtype: "success",
        is_error: true,
        result: "Session limit reached",
      }).events,
    ).toEqual([{ kind: "turn-failed", message: "Session limit reached" }]);
    expect(
      read({
        type: "system",
        subtype: "init",
        session_id: "s-2",
        mcp_servers: [{ name: "ajour", status: "failed" }],
      }).events,
    ).toEqual([
      { kind: "session", id: "s-2" },
      { kind: "mcp-failed", server: "ajour" },
    ]);
  });

  it("ends an interrupted turn as interrupted", () => {
    const codec = conversation.createCodec(conversationInput);
    codec.sendTurn("Explain this.");
    codec.interrupt();
    expect(
      codec.read(
        line({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
        }),
      ).events,
    ).toEqual([{ kind: "turn-interrupted" }]);
    // The next turn ends on its own again.
    codec.sendTurn("And this?");
    expect(
      codec.read(line({ type: "result", subtype: "success", is_error: false }))
        .events,
    ).toEqual([{ kind: "turn-done" }]);
  });
});
