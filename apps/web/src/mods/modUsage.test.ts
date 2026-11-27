import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildModUsage, type ModUsageSource } from "./modUsage.ts";

const NOW = Date.parse("2026-11-04T08:00:00Z");

type Turn = ModUsageSource["providerTurns"][number];

// Only the fields the tally reads; the rest of a provider turn is irrelevant here.
const turn = (status: Turn["status"], usage?: Record<string, unknown>): Turn =>
  ({ status, turnTokenUsage: usage }) as unknown as Turn;

const complete = (fields: Record<string, unknown>) => ({
  usageStatus: "complete",
  usageScope: "main_agent",
  hasSubagents: false,
  ...fields,
});

const source = (providerTurns: ModUsageSource["providerTurns"]): ModUsageSource => ({
  contextWindow: null,
  providerTurns,
  fallbackModel: "claude-opus-5-5",
  providerInstanceId: null,
  providers: [],
  sources: [],
});

describe("buildModUsage", () => {
  it("splits input into uncached, cache read and cache write, per model", () => {
    const message = buildModUsage(
      source([
        turn(
          "completed",
          complete({
            inputTokens: 1_000,
            cachedInputTokens: 600,
            cacheCreationTokens: 300,
            outputTokens: 50,
            reasoningTokens: 20,
            aiCredits: 2.5,
            models: ["claude-opus-5-5"],
          }),
        ),
        turn(
          "completed",
          complete({
            inputTokens: 500,
            cachedInputTokens: 500,
            cacheCreationTokens: 0,
            outputTokens: 10,
            aiCredits: 0.25,
            models: ["claude-opus-5-5"],
          }),
        ),
        turn(
          "completed",
          complete({ inputTokens: 40, outputTokens: 4, models: ["claude-haiku-4-5"] }),
        ),
      ]),
      NOW,
    );

    expect(message.models).toEqual([
      {
        model: "claude-opus-5-5",
        turns: 2,
        uncachedInputTokens: 100,
        cacheReadTokens: 1_100,
        cacheWriteTokens: 300,
        outputTokens: 60,
      },
      {
        model: "claude-haiku-4-5",
        turns: 1,
        uncachedInputTokens: 40,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 4,
      },
    ]);
    expect(message.incompleteTurns).toBe(0);
    expect(message.aiCredits).toBe(2.75);
    expect(message.fallbackModel).toBe("claude-opus-5-5");
  });

  it("files a turn that names no single model under unknown", () => {
    const message = buildModUsage(
      source([
        turn("completed", complete({ inputTokens: 10, outputTokens: 1 })),
        turn(
          "completed",
          complete({ inputTokens: 10, outputTokens: 1, models: ["claude-a", "claude-b"] }),
        ),
      ]),
      NOW,
    );

    expect(message.models).toHaveLength(1);
    expect(message.models[0]).toMatchObject({
      model: "unknown",
      turns: 2,
      uncachedInputTokens: 20,
    });
  });

  it("keeps AI credits when token usage is unavailable", () => {
    const message = buildModUsage(
      source([
        turn("completed", {
          usageScope: "main_agent",
          usageStatus: "unavailable",
          hasSubagents: false,
          aiCredits: 16.16335,
        }),
      ]),
      NOW,
    );

    expect(message.aiCredits).toBe(16.16335);
    expect(message.models).toEqual([]);
  });

  it("adds subagent and compaction work apart from the models", () => {
    const message = buildModUsage(
      source([
        turn(
          "completed",
          complete({
            inputTokens: 10,
            outputTokens: 1,
            models: ["claude-a"],
            otherUsage: { inputTokens: 900, outputTokens: 90 },
          }),
        ),
        turn(
          "completed",
          complete({
            inputTokens: 10,
            outputTokens: 1,
            models: ["claude-a"],
            otherUsage: { inputTokens: 100, outputTokens: 10 },
          }),
        ),
      ]),
      NOW,
    );

    expect(message.other).toEqual({ inputTokens: 1_000, outputTokens: 100 });
  });

  it("counts missing and partial usage as incomplete, but not a turn still in flight", () => {
    const message = buildModUsage(
      source([
        turn("running"),
        turn("pending"),
        turn("completed"),
        turn("failed", {
          usageStatus: "unavailable",
          usageScope: "main_agent",
          hasSubagents: false,
        }),
        turn("interrupted", {
          usageStatus: "partial",
          usageScope: "main_agent",
          hasSubagents: false,
          outputTokens: 7,
          models: ["claude-a"],
        }),
      ]),
      NOW,
    );

    expect(message.incompleteTurns).toBe(3);
    // The partial turn still contributes what it did report.
    expect(message.models).toEqual([
      {
        model: "claude-a",
        turns: 1,
        uncachedInputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 7,
      },
    ]);
  });

  it("leaves a local command out, since its counters are not model work", () => {
    const message = buildModUsage(
      source([
        turn(
          "completed",
          complete({ inputTokens: 5_000, outputTokens: 5_000, localCommand: true }),
        ),
      ]),
      NOW,
    );

    expect(message.models).toEqual([]);
    expect(message.incompleteTurns).toBe(0);
  });

  it("passes the context window on and reports no limits without a provider", () => {
    const message = buildModUsage(
      {
        ...source([]),
        contextWindow: {
          usedTokens: 412_000,
          maxTokens: 1_000_000,
          autoCompactThreshold: null,
        } as ModUsageSource["contextWindow"],
      },
      NOW,
    );

    expect(message.context).toEqual({
      usedTokens: 412_000,
      maxTokens: 1_000_000,
      autoCompactThreshold: null,
    });
    expect(message.limits).toBeNull();
  });

  it("maps the provider's limit windows, 5-hour and weekly", () => {
    const instanceId = "claudeAgent" as ProviderInstanceId;
    const provider = {
      instanceId,
      driver: "claudeAgent",
      enabled: true,
      auth: { status: "authenticated" },
      usageLimits: {
        checkedAt: "2026-11-04T07:59:00.000Z",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 38,
            resetsAt: "2026-11-04T10:00:00.000Z",
            windowDurationMins: 300,
          },
          { id: "seven_day", kind: "weekly", label: "7-day", usedPercent: 19 },
        ],
      },
    } as unknown as ServerProvider;

    const message = buildModUsage(
      { ...source([]), providerInstanceId: instanceId, providers: [provider] },
      NOW,
    );

    expect(message.limits).toEqual({
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "5-hour",
          usedPercent: 38,
          used: null,
          limit: null,
          unit: null,
          resetsAt: "2026-11-04T10:00:00.000Z",
          windowDurationMins: 300,
        },
        {
          id: "seven_day",
          kind: "weekly",
          label: "7-day",
          usedPercent: 19,
          used: null,
          limit: null,
          unit: null,
          resetsAt: null,
          windowDurationMins: null,
        },
      ],
      notice: null,
    });
  });
});
