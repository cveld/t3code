import type { ModSlot } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** What a mod may ask of the host. Anything that does not decode is ignored. */
const ModReady = Schema.Struct({ type: Schema.Literal("t3.ready") });
const ModResize = Schema.Struct({ type: Schema.Literal("t3.resize"), height: Schema.Finite });
const ModFetch = Schema.Struct({
  type: Schema.Literal("t3.fetch"),
  requestId: Schema.String.check(Schema.isMaxLength(128)),
  url: Schema.String.check(Schema.isMaxLength(2_048)),
});
const ModOpen = Schema.Struct({
  type: Schema.Literal("t3.open"),
  url: Schema.String.check(Schema.isMaxLength(2_048)),
});

const ModOpenInPane = Schema.Struct({
  type: Schema.Literal("t3.openInPane"),
  url: Schema.String.check(Schema.isMaxLength(2_048)),
  /** Name or id of the browser profile for the new tab; the host falls back to the user's default. */
  profile: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
});

/** Text for the composer of the thread the mod sits in. It is a draft: the person reads it and sends it. */
const ModDraftPrompt = Schema.Struct({
  type: Schema.Literal("t3.draftPrompt"),
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_000)),
});

export const ModToHostMessage = Schema.Union([
  ModReady,
  ModResize,
  ModFetch,
  ModOpen,
  ModOpenInPane,
  ModDraftPrompt,
]);
export type ModToHostMessage = typeof ModToHostMessage.Type;

const decodeModMessage = Schema.decodeUnknownOption(ModToHostMessage);

export function parseModMessage(data: unknown): ModToHostMessage | null {
  return Option.getOrNull(decodeModMessage(data));
}

/** Only an https URL is handed to the user's browser; a mod cannot open anything else. */
export function parseOpenableUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === ""
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/**
 * The persistent browser profile a mod asked for, by id or by name (any case). A profile that does not
 * exist, or the incognito one, is not honoured: the tab then opens in the user's default profile.
 */
export function resolveModProfileId(
  profiles: ReadonlyArray<{ readonly id: string; readonly name: string; readonly kind: string }>,
  requested: string | undefined,
): string | undefined {
  const wanted = requested?.trim();
  if (wanted === undefined || wanted === "") return undefined;
  const persistent = profiles.filter((profile) => profile.kind === "persistent");
  const lower = wanted.toLowerCase();
  return (
    persistent.find((profile) => profile.id === wanted) ??
    persistent.find((profile) => profile.name.toLowerCase() === lower)
  )?.id;
}

/** The composer text after a mod drafts `text`: below what the person already typed, never over it. */
export function appendDraftPrompt(existing: string, text: string): string {
  const kept = existing.replace(/\s+$/, "");
  return kept.length === 0 ? text : `${kept}\n\n${text}`;
}

export interface ModContextMessage {
  readonly type: "t3.context";
  readonly slot: ModSlot;
  readonly threadId: string;
  readonly projectName: string | null;
  readonly cwd: string | null;
  readonly theme: "light" | "dark";
}

export interface ModThreadEntry {
  readonly role: "user" | "assistant" | "tool";
  readonly tool?: string;
  /** Everything the entry said; for a tool, its arguments and then its result. */
  readonly text: string;
  /** Tool entries only: the arguments and the result apart, so a mod can weigh them differently. */
  readonly args?: string;
  readonly result?: string;
}

export interface ModThreadMessage {
  readonly type: "t3.thread";
  readonly entries: ReadonlyArray<ModThreadEntry>;
}

/** Main-agent token use of one model across the thread; input is split by how it was billed. */
export interface ModUsageModel {
  /** The provider's model id, or "unknown" when a turn named none or several. */
  readonly model: string;
  readonly turns: number;
  readonly uncachedInputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
}

export interface ModUsageWindow {
  readonly id: string;
  readonly kind: "session" | "weekly" | "monthly" | "other";
  readonly label: string;
  readonly usedPercent: number;
  readonly used: number | null;
  readonly limit: number | null;
  readonly unit: string | null;
  readonly resetsAt: string | null;
  readonly windowDurationMins: number | null;
}

/** The thread's context size, token use and the provider's limit windows, as the thread details show them. */
export interface ModUsageMessage {
  readonly type: "t3.usage";
  readonly context: {
    readonly usedTokens: number;
    readonly maxTokens: number | null;
    readonly autoCompactThreshold: number | null;
  } | null;
  readonly models: ReadonlyArray<ModUsageModel>;
  /** Subagent and compaction work: the provider reports it without a cache split or a model. */
  readonly other: { readonly inputTokens: number; readonly outputTokens: number };
  /** Turns whose usage is missing or partial, so the totals are a lower bound. */
  readonly incompleteTurns: number;
  readonly aiCredits: number;
  /** The thread's model, for turns that named none. */
  readonly fallbackModel: string | null;
  readonly limits: {
    readonly windows: ReadonlyArray<ModUsageWindow>;
    /** Why the windows are missing, when the provider said so. */
    readonly notice: string | null;
  } | null;
}

export type ModFetchReply =
  | {
      readonly type: "t3.fetch.result";
      readonly requestId: string;
      readonly status: number;
      readonly text: string;
    }
  | { readonly type: "t3.fetch.error"; readonly requestId: string; readonly message: string };

export type HostToModMessage =
  | ModContextMessage
  | ModThreadMessage
  | ModUsageMessage
  | ModFetchReply;
