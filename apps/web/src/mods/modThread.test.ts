import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildModThreadEntries,
  isFileTool,
  MOD_THREAD_MAX_ENTRIES,
  MOD_THREAD_MAX_ENTRY_CHARS,
} from "./modThread.ts";

// Only the fields the projection reads; the rest of a turn item is irrelevant here.
const projected = (item: Record<string, unknown>) =>
  ({ item }) as unknown as OrchestrationV2ProjectedTurnItem;

describe("buildModThreadEntries", () => {
  it("keeps messages and tool activity in order, with arguments and result apart", () => {
    const entries = buildModThreadEntries([
      projected({ type: "user_message", text: "check AB#21679" }),
      projected({ type: "command_execution", input: "az boards show AB#21679", output: "done" }),
      projected({
        type: "dynamic_tool",
        toolName: "mcp__igh-ledger__ledger_find",
        input: { q: "PR 3270" },
        output: { content: [{ type: "text", text: "pr 3270 [open]" }] },
      }),
      projected({ type: "assistant_message", text: "Linked." }),
    ]);

    expect(entries).toEqual([
      { role: "user", text: "check AB#21679" },
      {
        role: "tool",
        tool: "Bash",
        text: "az boards show AB#21679\ndone",
        args: "az boards show AB#21679",
        result: "done",
      },
      {
        role: "tool",
        tool: "mcp__igh-ledger__ledger_find",
        text: '{"q":"PR 3270"}\npr 3270 [open]',
        args: '{"q":"PR 3270"}',
        result: "pr 3270 [open]",
      },
      { role: "assistant", text: "Linked." },
    ]);
  });

  it("leaves out file tools and everything that is not a message or a tool", () => {
    const entries = buildModThreadEntries([
      projected({ type: "dynamic_tool", toolName: "Read", input: { file_path: "a.ts" } }),
      projected({ type: "dynamic_tool", toolName: "mcp__fs__read_file", input: {} }),
      projected({ type: "dynamic_tool", toolName: "Grep", input: { pattern: "AB#1" } }),
      projected({ type: "dynamic_tool", toolName: "view", viewedImagePath: "a.png", input: {} }),
      projected({ type: "file_change", fileName: "a.ts" }),
      projected({ type: "file_search", pattern: "AB#1" }),
      projected({ type: "reasoning", text: "thinking about PR 3270" }),
      projected({ type: "user_message", text: "" }),
    ]);

    expect(entries).toEqual([]);
  });

  it("sends the tool's arguments even when the server withheld its output", () => {
    const [entry] = buildModThreadEntries([
      projected({
        type: "dynamic_tool",
        toolName: "Bash",
        input: { command: "ls" },
        outputOmitted: true,
      }),
    ]);

    expect(entry).toMatchObject({ role: "tool", args: '{"command":"ls"}', result: "" });
  });

  it("keeps the latest entries and cuts each one", () => {
    const many = Array.from({ length: MOD_THREAD_MAX_ENTRIES + 50 }, (_, index) =>
      projected({ type: "user_message", text: `message ${index}` }),
    );
    const entries = buildModThreadEntries(many);

    expect(entries).toHaveLength(MOD_THREAD_MAX_ENTRIES);
    expect(entries[0]?.text).toBe("message 50");

    const [long] = buildModThreadEntries([
      projected({ type: "assistant_message", text: "x".repeat(MOD_THREAD_MAX_ENTRY_CHARS + 5) }),
    ]);
    const [tool] = buildModThreadEntries([
      projected({
        type: "command_execution",
        input: "y".repeat(50_000),
        output: "z".repeat(50_000),
      }),
    ]);

    expect(long?.text).toHaveLength(MOD_THREAD_MAX_ENTRY_CHARS);
    expect(tool?.text.length).toBeLessThanOrEqual(MOD_THREAD_MAX_ENTRY_CHARS + 1);
  });
});

describe("isFileTool", () => {
  it("matches the file tools of each provider and nothing else", () => {
    for (const name of ["Read", "edit", "MultiEdit", "NotebookEdit", "read_file", "apply_patch"]) {
      expect(isFileTool(name)).toBe(true);
    }
    expect(isFileTool("mcp__filesystem__write_file")).toBe(true);
    for (const name of ["Bash", "mcp__igh-ledger__ledger_find", "WebFetch", "Task"]) {
      expect(isFileTool(name)).toBe(false);
    }
  });
});
