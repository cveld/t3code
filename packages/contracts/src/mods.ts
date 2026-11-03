import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** A mod lives in `<home>/mods/<id>/`, and its manifest id must equal the folder name. */
export const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const ModId = Schema.String.check(Schema.isPattern(MOD_ID_PATTERN));
export type ModId = typeof ModId.Type;

const MOD_SLOTS = ["composer-above", "thread-details-side"] as const;
export const ModSlot = Schema.Literals(MOD_SLOTS);
export type ModSlot = typeof ModSlot.Type;

const MOD_DEFAULT_ENTRY = "index.html";
const MOD_MIN_HEIGHT = 40;
const MOD_MAX_HEIGHT = 600;
const MOD_DEFAULT_HEIGHT = 120;
const MOD_MAX_CONNECT_ORIGINS = 8;
export const MOD_MAX_ENTRY_BYTES = 512 * 1024;
export const MOD_MAX_FETCH_TEXT_BYTES = 1024 * 1024;

/** A plain file name inside the mod folder: no separators, no leading dot, no `..`. */
const MOD_ENTRY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const ModEntry = Schema.String.check(
  Schema.isPattern(MOD_ENTRY_PATTERN),
  Schema.makeFilter((value: string) => !value.includes(".."), { expected: "a name without .." }),
);

/** `https://host[:port]` only: an origin, never a path, query, credentials or another scheme. */
const MOD_ORIGIN_PATTERN = /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/;
export const ModConnectOrigin = Schema.String.check(
  Schema.isPattern(MOD_ORIGIN_PATTERN),
  Schema.isMaxLength(255),
);

export const ModManifest = Schema.Struct({
  id: ModId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  slots: Schema.Array(ModSlot).check(Schema.isMinLength(1), Schema.isMaxLength(MOD_SLOTS.length)),
  entry: ModEntry.pipe(Schema.withDecodingDefaultKey(Effect.succeed(MOD_DEFAULT_ENTRY))),
  /** Initial height in px; clients clamp it with `clampModHeight`. */
  height: Schema.optionalKey(Schema.Finite),
  /** Origins `mods.fetch` may call for this mod. */
  connect: Schema.optionalKey(
    Schema.Array(ModConnectOrigin).check(Schema.isMaxLength(MOD_MAX_CONNECT_ORIGINS)),
  ),
});
export type ModManifest = typeof ModManifest.Type;

export function clampModHeight(height: number | undefined): number {
  if (height === undefined || !Number.isFinite(height)) return MOD_DEFAULT_HEIGHT;
  return Math.min(MOD_MAX_HEIGHT, Math.max(MOD_MIN_HEIGHT, Math.round(height)));
}

export const ModsListInput = Schema.Struct({});
export type ModsListInput = typeof ModsListInput.Type;

/** A mod folder that could not be loaded; `id` is the folder name, which may not be a valid id. */
export const ModProblem = Schema.Struct({
  id: Schema.String,
  reason: Schema.String,
});
export type ModProblem = typeof ModProblem.Type;

export const ModsListResult = Schema.Struct({
  mods: Schema.Array(ModManifest),
  problems: Schema.Array(ModProblem),
});
export type ModsListResult = typeof ModsListResult.Type;

export const ModsReadInput = Schema.Struct({ id: ModId });
export type ModsReadInput = typeof ModsReadInput.Type;

export const ModsReadResult = Schema.Struct({
  manifest: ModManifest,
  html: Schema.String,
});
export type ModsReadResult = typeof ModsReadResult.Type;

export const ModsFetchInput = Schema.Struct({
  id: ModId,
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
});
export type ModsFetchInput = typeof ModsFetchInput.Type;

export const ModsFetchResult = Schema.Struct({
  status: Schema.Int,
  text: Schema.String,
});
export type ModsFetchResult = typeof ModsFetchResult.Type;

export class ModsError extends Schema.TaggedError<ModsError>()("ModsError", {
  reason: Schema.Literals([
    "not-found",
    "invalid-manifest",
    "unsafe-entry",
    "too-large",
    "origin-not-allowed",
    "unreachable",
    "timeout",
    "unreadable",
  ]),
  id: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    const subject = this.id === undefined ? "mod" : `mod '${this.id}'`;
    switch (this.reason) {
      case "not-found":
        return `The ${subject} is not installed.`;
      case "invalid-manifest":
        return `The ${subject} has an invalid mod.json.`;
      case "unsafe-entry":
        return `The entry file of ${subject} is not inside its folder.`;
      case "too-large":
        return `The ${subject} is too large.`;
      case "origin-not-allowed":
        return `The ${subject} may not call that address.`;
      case "unreachable":
        return `The ${subject} request could not be completed.`;
      case "timeout":
        return `The ${subject} request timed out.`;
      case "unreadable":
        return `The ${subject} could not be read.`;
    }
  }
}
