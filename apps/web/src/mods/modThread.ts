import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { turnItemOutputText } from "@t3tools/client-runtime/work-log/item-detail";

import type { ModThreadEntry } from "./modMessages.ts";

export const MOD_THREAD_MAX_ENTRIES = 200;
export const MOD_THREAD_MAX_ENTRY_CHARS = 20_000;
const MAX_ARGS_CHARS = 8_000;

// File tools carry code and file contents, whose refs (test data, comments) are not work. Names are
// compared lowercase without punctuation, after the `mcp__server__` prefix, so Claude's `Read`,
// Codex's `read_file` and an MCP filesystem server's tools all land on the same entries.
const FILE_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "edit",
  "write",
  "multiedit",
  "notebookedit",
  "grep",
  "glob",
  "readfile",
  "readmanyfiles",
  "writefile",
  "editfile",
  "applypatch",
  "listdir",
  "listdirectory",
  "searchfiles",
  "findfiles",
  "viewimage",
]);

export function isFileTool(toolName: string): boolean {
  const base = toolName.split("__").at(-1) ?? toolName;
  return FILE_TOOLS.has(base.toLowerCase().replaceAll(/[^a-z0-9]/g, ""));
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}

function toolEntry(tool: string, args: string, result: string | null): ModThreadEntry {
  const cutArgs = cut(args, MAX_ARGS_CHARS);
  const cutResult = cut(result ?? "", Math.max(0, MOD_THREAD_MAX_ENTRY_CHARS - cutArgs.length));
  return {
    role: "tool",
    tool,
    text: cutResult === "" ? cutArgs : `${cutArgs}\n${cutResult}`,
    args: cutArgs,
    result: cutResult,
  };
}

function stringifyArgs(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function entryOf(projected: OrchestrationV2ProjectedTurnItem): ModThreadEntry | null {
  const item = projected.item;
  switch (item.type) {
    case "user_message":
      return item.text === ""
        ? null
        : { role: "user", text: cut(item.text, MOD_THREAD_MAX_ENTRY_CHARS) };
    case "assistant_message":
      return item.text === ""
        ? null
        : { role: "assistant", text: cut(item.text, MOD_THREAD_MAX_ENTRY_CHARS) };
    case "command_execution":
      return toolEntry("Bash", item.input, turnItemOutputText(item));
    case "dynamic_tool": {
      const tool = item.toolName ?? "tool";
      if (item.viewedImagePath !== undefined || isFileTool(tool)) return null;
      return toolEntry(tool, stringifyArgs(item.input), turnItemOutputText(item));
    }
    case "web_search":
      return toolEntry("WebSearch", (item.patterns ?? []).join("\n"), turnItemOutputText(item));
    case "subagent":
      return toolEntry("Task", item.prompt, item.result);
    default:
      // File edits and searches, reasoning, plans and notices are not what a mod reads.
      return null;
  }
}

/**
 * What mods may read of a thread: its messages and the tools the agent ran, in order. A command's
 * or tool's output is missing while the server withholds it (`outputOmitted`).
 */
export function buildModThreadEntries(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ModThreadEntry[] {
  const entries: ModThreadEntry[] = [];
  for (const item of items) {
    const entry = entryOf(item);
    if (entry !== null) entries.push(entry);
  }
  return entries.slice(-MOD_THREAD_MAX_ENTRIES);
}
