import type {
  OrchestrationV2ProviderTurn,
  ProviderInstanceId,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { collectProviderUsageLimits } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ModUsageMessage, ModUsageModel } from "./modMessages.ts";

/** What the thread view already holds; `buildModUsage` turns it into the message a mod receives. */
export interface ModUsageSource {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly providerTurns: ReadonlyArray<
    Pick<OrchestrationV2ProviderTurn, "status" | "turnTokenUsage">
  >;
  /** The thread's model, for turns that named none. */
  readonly fallbackModel: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
}

const UNKNOWN_MODEL = "unknown";

// A turn that has not finished has no usage yet; that is not a gap in the totals.
const IN_FLIGHT = new Set<string>(["pending", "running"]);

interface Tally {
  turns: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

/**
 * Sums the main agent's token use per model. Input counts cache reads and writes, so the uncached
 * part is what is left; reasoning tokens are part of the output and are not added again.
 */
function tallyTurns(turns: ModUsageSource["providerTurns"]) {
  const byModel = new Map<string, Tally>();
  const other = { inputTokens: 0, outputTokens: 0 };
  let incompleteTurns = 0;
  let aiCredits = 0;

  for (const turn of turns) {
    const usage = turn.turnTokenUsage;
    if (usage === undefined) {
      if (!IN_FLIGHT.has(turn.status)) incompleteTurns += 1;
      continue;
    }
    // A local command reports counters that describe its result, not model work.
    if (usage.localCommand === true) continue;
    if (usage.usageStatus !== "complete") incompleteTurns += 1;
    aiCredits += usage.aiCredits ?? 0;
    if (usage.usageStatus === "unavailable") continue;

    const cacheRead = usage.cachedInputTokens ?? 0;
    const cacheWrite = usage.cacheCreationTokens ?? 0;
    const model = usage.models?.length === 1 ? usage.models[0]! : UNKNOWN_MODEL;
    const tally = byModel.get(model) ?? {
      turns: 0,
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    };
    tally.turns += 1;
    tally.uncachedInputTokens += Math.max(0, (usage.inputTokens ?? 0) - cacheRead - cacheWrite);
    tally.cacheReadTokens += cacheRead;
    tally.cacheWriteTokens += cacheWrite;
    tally.outputTokens += usage.outputTokens ?? 0;
    byModel.set(model, tally);

    other.inputTokens += usage.otherUsage?.inputTokens ?? 0;
    other.outputTokens += usage.otherUsage?.outputTokens ?? 0;
  }

  const models: ModUsageModel[] = [...byModel].map(([model, tally]) => ({ model, ...tally }));
  return { models, other, incompleteTurns, aiCredits };
}

function limitsOf(source: ModUsageSource, now: number): ModUsageMessage["limits"] {
  const { providerInstanceId, providers, sources } = source;
  if (providerInstanceId === null) return null;
  // The same pick as the thread details: this instance's own entry, else its own snapshot.
  const report = collectProviderUsageLimits(providerInstanceId, providers, sources, now);
  const limits =
    report?.accounts.find((entry) => entry.instanceId === providerInstanceId)?.limits ??
    providers.find((provider) => provider.instanceId === providerInstanceId)?.usageLimits;
  if (!limits) return null;
  return {
    windows: limits.windows.map((window) => ({
      id: window.id,
      kind: window.kind,
      label: window.label,
      usedPercent: window.usedPercent,
      used: window.used ?? null,
      limit: window.limit ?? null,
      unit: window.unit ?? null,
      resetsAt: window.resetsAt ?? null,
      windowDurationMins: window.windowDurationMins ?? null,
    })),
    notice: limitsNotice(limits),
  };
}

export function buildModUsage(source: ModUsageSource, now: number): ModUsageMessage {
  const { models, other, incompleteTurns, aiCredits } = tallyTurns(source.providerTurns);
  const context = source.contextWindow;
  return {
    type: "t3.usage",
    context:
      context === null
        ? null
        : {
            usedTokens: context.usedTokens,
            maxTokens: context.maxTokens ?? null,
            autoCompactThreshold: context.autoCompactThreshold ?? null,
          },
    models,
    other,
    incompleteTurns,
    aiCredits,
    fallbackModel: source.fallbackModel,
    limits: limitsOf(source, now),
  };
}
