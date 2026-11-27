import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as AcpSchema from "effect-acp/compat";
import * as AcpErrors from "effect-acp/errors";
import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";
import type { TurnTokenUsage } from "@t3tools/contracts";
import type {
  AcpAdapterV2ExtensionContext,
  AcpAdapterV2SubagentUpdate,
} from "@t3tools/provider-acp/server/adapter";
import type { ProviderUsageLimitsReport } from "@t3tools/provider-core/server/snapshot";

// The opt-in raw feed identifies each chunk by the preceding assistant.*_delta task call id.

const COPILOT_META_KEY = "github.com/copilot";
const COPILOT_SESSION_EVENT = "github.com/copilot/sessionEvent";

export const copilotClientCapabilitiesMeta = {
  [COPILOT_META_KEY]: {
    events: [
      "subagent.started",
      "subagent.completed",
      "subagent.failed",
      "assistant.message_delta",
      "assistant.reasoning_delta",
      "session.compaction_complete",
      "assistant.turn_start",
      "assistant.idle",
      "tool.execution_start",
      "model.model_call_success",
    ],
  },
};

const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);

/** Copilot keeps failing every prompt with these until its process is replaced. */
const COPILOT_LOST_SESSION_MARKERS = [
  "session event delivery failed: session not found: ",
  "session lock unavailable during is_session_generation_current: acquisition timed out",
];

export function isCopilotLostSessionError(error: unknown): boolean {
  if (!isAcpRequestError(error) || error.method !== "session/prompt" || error.code !== -32603) {
    return false;
  }
  // Older Copilot reports the cause in data.details; its native ACP layer (1.0.105) in the message.
  return [error.errorMessage, record(error.data)?.details].some(
    (text) =>
      typeof text === "string" &&
      COPILOT_LOST_SESSION_MARKERS.some((marker) => text.includes(marker)),
  );
}

const CopilotSessionEvent = Schema.Struct({
  sessionId: Schema.String,
  type: Schema.String,
  agentId: Schema.optionalKey(Schema.String),
  timestamp: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const childSessionId = (taskToolCallId: string) => `copilot-task:${taskToolCallId}`;

// Copilot's tool_call reports MCP calls and glob/grep as kind "read" under a flattened title.
type CopilotToolIdentity =
  | { readonly kind: "mcp"; readonly server: string; readonly tool: string }
  | { readonly kind: "search" };

const COPILOT_SEARCH_TOOLS = new Set(["glob", "grep", "rg"]);

const COPILOT_QUOTA_LABELS: Record<string, string> = {
  premium_interactions: "Copilot plan",
  chat: "Chat",
  completions: "Completions",
};

function quotaWindowDurationMins(resetDate: string, checkedAt: string): number | undefined {
  const parts = resetDate.match(/^(\d{4})-(\d{2})-(\d{2})T(.+)$/);
  const reset = Date.parse(resetDate);
  if (parts === null || !Number.isFinite(reset) || !Number.isFinite(Date.parse(checkedAt)))
    return undefined;
  let previousYear = Number(parts[1]);
  let previousMonth = Number(parts[2]) - 1;
  if (previousMonth === 0) {
    previousYear -= 1;
    previousMonth = 12;
  }
  const leapYear = previousYear % 4 === 0 && (previousYear % 100 !== 0 || previousYear % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const previousDay = Math.min(Number(parts[3]), daysInMonth[previousMonth - 1]!);
  const previousReset = Date.parse(
    `${previousYear}-${String(previousMonth).padStart(2, "0")}-${String(previousDay).padStart(2, "0")}T${parts[4]}`,
  );
  const duration = reset - previousReset;
  return duration > 0 ? duration / 60_000 : undefined;
}

/** Convert Copilot's model-call entitlement headers to the provider-neutral limit format. */
export function copilotUsageLimitsFromEvent(
  data: Record<string, unknown>,
  checkedAt: string | undefined,
): ProviderUsageLimitsReport | undefined {
  if (checkedAt === undefined || !Number.isFinite(Date.parse(checkedAt))) return undefined;
  const snapshots = record(data.quotaSnapshots);
  if (snapshots === undefined) return undefined;

  const windows = Object.entries(snapshots).flatMap(([key, value]) => {
    const quota = record(value);
    if (quota === undefined || quota.isUnlimitedEntitlement === true) return [];
    const entitlement =
      typeof quota.entitlementRequests === "number" ? quota.entitlementRequests : undefined;
    const used = typeof quota.usedRequests === "number" ? quota.usedRequests : undefined;
    const remaining =
      typeof quota.remainingPercentage === "number" ? quota.remainingPercentage : undefined;
    const inferredRemaining =
      entitlement !== undefined && entitlement > 0 && used !== undefined && Number.isFinite(used)
        ? 100 - (used / entitlement) * 100
        : undefined;
    const remainingPercent =
      remaining !== undefined && Number.isFinite(remaining) ? remaining : inferredRemaining;
    if (remainingPercent === undefined || !Number.isFinite(remainingPercent)) return [];

    const resetsAt =
      typeof quota.resetDate === "string" && Number.isFinite(Date.parse(quota.resetDate))
        ? quota.resetDate
        : undefined;
    const windowDurationMins =
      resetsAt === undefined ? undefined : quotaWindowDurationMins(resetsAt, checkedAt);
    return [
      {
        id: `copilot-${key}`,
        kind: "monthly" as const,
        label:
          COPILOT_QUOTA_LABELS[key] ??
          key.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
        usedPercent: Math.max(0, Math.min(100, 100 - remainingPercent)),
        ...(used === undefined ? {} : { used }),
        ...(entitlement === undefined || entitlement < 0 ? {} : { limit: entitlement }),
        unit: "credits",
        ...(resetsAt === undefined ? {} : { resetsAt }),
        ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
      },
    ];
  });

  return windows.length === 0 ? undefined : { checkedAt, windows, complete: true };
}

interface CopilotSessionAttribution {
  delta: { readonly kind: string; readonly text: string; readonly task?: string } | undefined;
  readonly taskByAgentId: Map<string, string>;
  readonly toolIdentityByCallId: Map<string, CopilotToolIdentity>;
  aiCredits: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  models: Set<string>;
}

function copilotToolIdentity(data: Record<string, unknown>): CopilotToolIdentity | undefined {
  const server = typeof data.mcpServerName === "string" ? data.mcpServerName.trim() : "";
  const tool = typeof data.mcpToolName === "string" ? data.mcpToolName.trim() : "";
  if (server.length > 0 && tool.length > 0) return { kind: "mcp", server, tool };
  return typeof data.toolName === "string" && COPILOT_SEARCH_TOOLS.has(data.toolName)
    ? { kind: "search" }
    : undefined;
}

const nonNegativeNumber = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

export function copilotTokenUsageFromEvent(data: Record<string, unknown>) {
  const response = record(data.responseUsage);
  const rawDetails = record(data.copilotUsage)?.token_details;
  const details = Array.isArray(rawDetails)
    ? (rawDetails as ReadonlyArray<unknown>).map(record)
    : [];
  const tokenDetail = (type: string) =>
    details.reduce(
      (total, detail) =>
        total + (detail?.token_type === type ? nonNegativeNumber(detail.token_count) : 0),
      0,
    );
  const promptDetails = record(response?.prompt_tokens_details);
  const completionDetails = record(response?.completion_tokens_details);
  const cacheRead = nonNegativeNumber(promptDetails?.cached_tokens) || tokenDetail("cache_read");
  const cacheWrite =
    nonNegativeNumber(promptDetails?.cache_creation_tokens) || tokenDetail("cache_write");
  const input =
    nonNegativeNumber(response?.prompt_tokens) || tokenDetail("input") + cacheRead + cacheWrite;
  const output = nonNegativeNumber(response?.completion_tokens) || tokenDetail("output");
  const reasoning =
    nonNegativeNumber(completionDetails?.reasoning_tokens) || tokenDetail("reasoning");
  const model = record(data.modelCall)?.model;

  return {
    inputTokens: input,
    cachedInputTokens: cacheRead,
    cacheCreationTokens: cacheWrite,
    outputTokens: output,
    reasoningTokens: reasoning,
    model: typeof model === "string" ? model : undefined,
  };
}

export function makeCopilotSubagentRouting(
  onUsageLimits?: (report: ProviderUsageLimitsReport) => Effect.Effect<void>,
) {
  const sessions = new Map<string, CopilotSessionAttribution>();
  const session = (sessionId: string) => {
    let current = sessions.get(sessionId);
    if (current === undefined) {
      current = {
        delta: undefined,
        taskByAgentId: new Map(),
        toolIdentityByCallId: new Map(),
        aiCredits: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        models: new Set(),
      };
      sessions.set(sessionId, current);
    }
    return current;
  };
  const release = (sessionId: string, current: CopilotSessionAttribution) => {
    if (
      current.delta === undefined &&
      current.taskByAgentId.size === 0 &&
      current.toolIdentityByCallId.size === 0 &&
      current.aiCredits === 0 &&
      current.inputTokens === 0 &&
      current.outputTokens === 0
    ) {
      sessions.delete(sessionId);
    }
  };

  const registerExtensions = (context: AcpAdapterV2ExtensionContext) =>
    context.runtime.handleExtNotification(COPILOT_SESSION_EVENT, CopilotSessionEvent, (event) => {
      const data = event.data ?? {};
      switch (event.type) {
        case "model.model_call_success": {
          const copilotUsage = record(data.copilotUsage);
          const nanoAiu = copilotUsage?.total_nano_aiu;
          const current = session(event.sessionId);
          if (typeof nanoAiu === "number" && Number.isFinite(nanoAiu) && nanoAiu > 0) {
            current.aiCredits += nanoAiu / 1_000_000_000;
          }
          if (event.agentId === undefined) {
            const tokenUsage = copilotTokenUsageFromEvent(data);
            current.inputTokens += tokenUsage.inputTokens;
            current.cachedInputTokens += tokenUsage.cachedInputTokens;
            current.cacheCreationTokens += tokenUsage.cacheCreationTokens;
            current.outputTokens += tokenUsage.outputTokens;
            current.reasoningTokens += tokenUsage.reasoningTokens;
            if (tokenUsage.model !== undefined) current.models.add(tokenUsage.model);
          }
          const limits = copilotUsageLimitsFromEvent(data, event.timestamp);
          return limits === undefined || onUsageLimits === undefined
            ? Effect.void
            : onUsageLimits(limits);
        }
        case "assistant.message_delta":
        case "assistant.reasoning_delta": {
          if (typeof data.deltaContent !== "string") return Effect.void;
          const current = session(event.sessionId);
          // Copilot 1.0.114+ names a subagent's deltas only by agentId, without parentToolCallId.
          const task =
            typeof data.parentToolCallId === "string"
              ? data.parentToolCallId
              : event.agentId === undefined
                ? undefined
                : current.taskByAgentId.get(event.agentId);
          current.delta = {
            kind: event.type,
            text: data.deltaContent,
            ...(task === undefined ? {} : { task }),
          };
          return Effect.void;
        }
        case "subagent.started": {
          if (event.agentId !== undefined && typeof data.toolCallId === "string") {
            session(event.sessionId).taskByAgentId.set(event.agentId, data.toolCallId);
          }
          return Effect.void;
        }
        case "tool.execution_start": {
          const identity = copilotToolIdentity(data);
          if (identity !== undefined && typeof data.toolCallId === "string") {
            session(event.sessionId).toolIdentityByCallId.set(data.toolCallId, identity);
          }
          return Effect.void;
        }
        case "subagent.completed":
        case "subagent.failed": {
          const current = sessions.get(event.sessionId);
          if (current !== undefined && event.agentId !== undefined) {
            current.taskByAgentId.delete(event.agentId);
            release(event.sessionId, current);
          }
          if (typeof data.toolCallId !== "string") return Effect.void;
          // Background tasks end only here; their tool call settles at launch.
          return context.finishSubagent({
            sessionId: event.sessionId,
            childSessionId: childSessionId(data.toolCallId),
            status: event.type === "subagent.failed" ? "failed" : "completed",
            result: typeof data.error === "string" ? data.error : null,
          });
        }
        // Copilot sends no ACP compaction_update; agentId marks a subagent's own compaction.
        // Older Copilot builds report a successful compaction without `outcome`.
        case "session.compaction_complete": {
          if (
            event.agentId !== undefined ||
            data.success !== true ||
            (data.outcome !== undefined && data.outcome !== "applied")
          ) {
            return Effect.void;
          }
          return context.markSessionCompacted(event.sessionId);
        }
        // Copilot holds session/prompt while an attached async shell runs (github/copilot-cli#5293).
        case "assistant.turn_start":
        case "assistant.idle": {
          if (event.agentId !== undefined || data.aborted === true) return Effect.void;
          return context.reportForegroundWork({
            sessionId: event.sessionId,
            state: event.type === "assistant.idle" ? "idle" : "running",
          });
        }
        default:
          return Effect.void;
      }
    });

  const normalizeSessionUpdate = (
    notification: AcpSchema.SessionNotification,
  ): AcpSchema.SessionNotification => {
    const update = notification.update;
    const current = sessions.get(notification.sessionId);
    if (current === undefined) return notification;
    let task: string | undefined;
    let normalized = notification;
    if (
      update.sessionUpdate === "agent_message_chunk" ||
      update.sessionUpdate === "agent_thought_chunk"
    ) {
      const delta = current.delta;
      current.delta = undefined;
      release(notification.sessionId, current);
      const kind =
        update.sessionUpdate === "agent_message_chunk"
          ? "assistant.message_delta"
          : "assistant.reasoning_delta";
      if (
        delta?.kind === kind &&
        update.content.type === "text" &&
        update.content.text === delta.text
      ) {
        task = delta.task;
      }
    } else if (
      update.sessionUpdate === "tool_call" ||
      update.sessionUpdate === "tool_call_update"
    ) {
      const agentId = record(record(update._meta)?.[COPILOT_META_KEY])?.agentId;
      task = typeof agentId === "string" ? current.taskByAgentId.get(agentId) : undefined;
      const identity = current.toolIdentityByCallId.get(update.toolCallId);
      if (identity !== undefined) {
        if (update.status === "completed" || update.status === "failed") {
          current.toolIdentityByCallId.delete(update.toolCallId);
          release(notification.sessionId, current);
        }
        normalized = {
          ...notification,
          update:
            identity.kind === "search"
              ? { ...update, kind: "search" }
              : {
                  ...update,
                  _meta: { ...update._meta, serverId: identity.server, toolName: identity.tool },
                },
        };
      }
    }
    return task === undefined ? normalized : { ...normalized, sessionId: childSessionId(task) };
  };

  const augmentTurnTokenUsage = (sessionId: string, usage: TurnTokenUsage) => {
    const current = sessions.get(sessionId);
    if (current === undefined) return usage;
    const hasTokens = current.inputTokens > 0 || current.outputTokens > 0;
    const aiCredits = current.aiCredits > 0 ? current.aiCredits : undefined;
    const next =
      !hasTokens && aiCredits === undefined
        ? usage
        : ({
            ...usage,
            ...(hasTokens
              ? {
                  usageStatus:
                    usage.usageStatus === "partial" ? ("partial" as const) : ("complete" as const),
                  inputTokens: current.inputTokens,
                  cachedInputTokens: current.cachedInputTokens,
                  cacheCreationTokens: current.cacheCreationTokens,
                  outputTokens: current.outputTokens,
                  reasoningTokens: current.reasoningTokens,
                  models: [...current.models],
                }
              : {}),
            ...(aiCredits === undefined ? {} : { aiCredits }),
          } as TurnTokenUsage);
    current.aiCredits = 0;
    current.inputTokens = 0;
    current.cachedInputTokens = 0;
    current.cacheCreationTokens = 0;
    current.outputTokens = 0;
    current.reasoningTokens = 0;
    current.models.clear();
    release(sessionId, current);
    return next;
  };

  return { registerExtensions, normalizeSessionUpdate, augmentTurnTokenUsage };
}

export function extractCopilotSubagentUpdate(
  tool: AcpToolCallState,
): AcpAdapterV2SubagentUpdate | undefined {
  const input = record(tool.data.rawInput);
  if (typeof input?.agent_type !== "string" || typeof input.prompt !== "string") return undefined;
  const output = record(tool.data.rawOutput)?.content;
  const background = input.mode === "background";
  const status =
    tool.status === "failed"
      ? "failed"
      : tool.status === "completed" && !background
        ? "completed"
        : "running";
  return {
    nativeTaskId: tool.toolCallId,
    childSessionId: childSessionId(tool.toolCallId),
    prompt: input.prompt,
    title: typeof input.description === "string" ? input.description : null,
    model: typeof input.model === "string" ? input.model : null,
    status,
    result: status !== "running" && typeof output === "string" ? output : null,
  };
}
