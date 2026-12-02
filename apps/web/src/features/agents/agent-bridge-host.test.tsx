// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Handoff } from "@ajour/shared/handoffs";
import { watchAgentTurn } from "@/lib/agent-turns";
import { setHandoffs, useHandoffs } from "@/lib/handoffs";
import { useAgentBridgeState } from "./agent-bridge-state";
import { AgentBridgeHost } from "./agent-bridge-host";

const { settings, runToolCall, postResult, setVisibility } = vi.hoisted(() => ({
  settings: { enabled: true },
  runToolCall: vi.fn(async (_call: unknown) => ({
    requestId: "call-1",
    ok: true,
    output: null,
  })),
  postResult: vi.fn(async () => ({ ok: true })),
  setVisibility: vi.fn(async () => undefined),
}));
vi.mock("@/lib/mcp-settings", () => ({
  useMcpSettings: () => ({ kind: "ready", settings }),
}));
vi.mock("@/lib/app-api", () => ({
  appApiUrl: (path: string) => `http://window.test${path}`,
  postMcpBridgeResult: postResult,
  setHandoffVisibility: setVisibility,
}));
vi.mock("./agent-tool-runner", () => ({ runAgentToolCall: runToolCall }));

class FakeEventSource extends EventTarget {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) {
    super();
    FakeEventSource.instances.push(this);
  }
  send(event: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(data) }));
  }
}

const handoff: Handoff = {
  id: "h",
  pluginId: "p",
  toolId: "t",
  workItemId: "i",
  projectId: "p",
  folderId: "f",
  title: "Thread",
  threadId: "thread",
  native: {},
  state: "working",
  startedAt: 1,
  checkedAt: 1,
  changedAt: 1,
  history: [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  FakeEventSource.instances = [];
});

it.each([true, false])(
  "runs tool calls and hands over turn events with MCP enabled=%s, on the MCP tool route only when enabled",
  async (enabled) => {
    settings.enabled = enabled;
    vi.stubGlobal("EventSource", FakeEventSource);
    setHandoffs([]);
    render(<AgentBridgeHost />);
    const records = renderHook(() => useHandoffs());
    const bridge = renderHook(() => useAgentBridgeState());
    const stream = FakeEventSource.instances[0]!;
    expect(stream.url).toBe(
      `http://window.test/api/${enabled ? "mcp" : "handoffs"}/bridge`,
    );
    act(() => {
      stream.onopen?.();
      stream.send("handoffs", [handoff]);
    });
    expect(records.result.current).toEqual([handoff]);
    expect(bridge.result.current.status).toBe("connected");
    expect(setVisibility).toHaveBeenCalledWith(true);
    // A timesheet chat's turn and its client's tool call reach the window
    // with MCP off too (the agent panel's chat).
    const turnId = `turn-${enabled}`;
    const turnEvents: unknown[] = [];
    const unwatch = watchAgentTurn(turnId, (event) => turnEvents.push(event));
    act(() => {
      stream.send("agent-turn", {
        type: "started",
        turnId,
        conversationId: "conv-1",
      });
      stream.send("tool-call", {
        requestId: "call-1",
        tool: "edit_entries",
        input: { changes: [{ entryId: "e1", note: "Daily standup" }] },
        client: { id: "c", name: "Claude Code, timesheet chat" },
        turn: { turnId, conversationId: "conv-1" },
      });
    });
    unwatch();
    expect(turnEvents).toEqual([
      { type: "started", turnId, conversationId: "conv-1" },
    ]);
    await waitFor(() =>
      expect(postResult).toHaveBeenCalledWith({
        requestId: "call-1",
        ok: true,
        output: null,
      }),
    );
    expect(runToolCall).toHaveBeenCalledOnce();
    expect(runToolCall.mock.calls[0]![0]).toMatchObject({
      turn: { turnId },
    });
  },
);
