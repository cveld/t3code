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

export const ModToHostMessage = Schema.Union([ModReady, ModResize, ModFetch, ModOpen]);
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

export type ModFetchReply =
  | {
      readonly type: "t3.fetch.result";
      readonly requestId: string;
      readonly status: number;
      readonly text: string;
    }
  | { readonly type: "t3.fetch.error"; readonly requestId: string; readonly message: string };

export type HostToModMessage = ModContextMessage | ModThreadMessage | ModFetchReply;
