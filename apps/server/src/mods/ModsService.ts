import {
  MOD_ID_PATTERN,
  MOD_MAX_ENTRY_BYTES,
  MOD_MAX_FETCH_TEXT_BYTES,
  ModManifest,
  ModsError,
  type ModProblem,
  type ModsFetchInput,
  type ModsFetchResult,
  type ModsListResult,
  type ModsReadInput,
  type ModsReadResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as ServerConfig from "../config.ts";

const MANIFEST_FILE = "mod.json";
const MAX_MANIFEST_BYTES = 16 * 1024;
const MAX_PROBLEM_DETAIL_LENGTH = 200;
const FETCH_TIMEOUT = "5 seconds";

const decodeManifestJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ModManifest));

type LoadedMod =
  | { readonly _tag: "absent" }
  | { readonly _tag: "invalid"; readonly detail: string }
  | { readonly _tag: "ok"; readonly manifest: ModManifest; readonly root: string };

export class ModsService extends Context.Service<
  ModsService,
  {
    /** Never fails: a broken mod folder is reported in `problems`. */
    readonly list: Effect.Effect<ModsListResult>;
    readonly read: (input: ModsReadInput) => Effect.Effect<ModsReadResult, ModsError>;
    readonly fetch: (input: ModsFetchInput) => Effect.Effect<ModsFetchResult, ModsError>;
  }
>()("t3/mods/ModsService") {}

const noneOnNotFound = <A, R>(effect: Effect.Effect<A, PlatformError, R>) =>
  effect.pipe(
    Effect.asSome,
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound" ? Effect.succeedNone : Effect.fail(error),
    }),
  );

const parseUrl = (value: string) => {
  try {
    return Option.some(new URL(value));
  } catch {
    return Option.none();
  }
};

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const httpClient = yield* HttpClient.HttpClient;
  const modsDir = path.join(config.baseDir, "mods");

  const isInside = (root: string, candidate: string) => {
    const relative = path.relative(root, candidate);
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };

  const unreadable = (id: string) => (cause: unknown) =>
    new ModsError({ reason: "unreadable", id, cause });

  /** Resolves symlinks and junctions, so a containment check sees where a path really points. */
  const resolveReal = (target: string) => noneOnNotFound(fileSystem.realPath(target));

  const loadMod = Effect.fn("ModsService.loadMod")(function* (folder: string) {
    const root = yield* resolveReal(path.join(modsDir, folder));
    if (Option.isNone(root)) return { _tag: "absent" } satisfies LoadedMod;
    const rootInfo = yield* fileSystem.stat(root.value);
    if (rootInfo.type !== "Directory") return { _tag: "absent" } satisfies LoadedMod;
    if (!MOD_ID_PATTERN.test(folder)) {
      return {
        _tag: "invalid",
        detail: "The folder name is not a valid mod id.",
      } satisfies LoadedMod;
    }

    const manifestPath = yield* resolveReal(path.join(root.value, MANIFEST_FILE));
    if (Option.isNone(manifestPath)) {
      return { _tag: "invalid", detail: `${MANIFEST_FILE} is missing.` } satisfies LoadedMod;
    }
    if (!isInside(root.value, manifestPath.value)) {
      return {
        _tag: "invalid",
        detail: `${MANIFEST_FILE} is not inside the mod folder.`,
      } satisfies LoadedMod;
    }
    const manifestInfo = yield* fileSystem.stat(manifestPath.value);
    if (manifestInfo.type !== "File" || Number(manifestInfo.size) > MAX_MANIFEST_BYTES) {
      return {
        _tag: "invalid",
        detail: `${MANIFEST_FILE} is not a small regular file.`,
      } satisfies LoadedMod;
    }

    const text = yield* fileSystem.readFileString(manifestPath.value);
    const decoded = yield* decodeManifestJson(text).pipe(
      Effect.match({
        // The first line names the field that failed; the rest echoes the file back.
        onFailure: (error) => ({
          manifest: undefined,
          detail: (error.message.split("\n")[0] ?? "").slice(0, MAX_PROBLEM_DETAIL_LENGTH),
        }),
        onSuccess: (manifest) => ({ manifest, detail: "" }),
      }),
    );
    const manifest = decoded.manifest;
    if (manifest === undefined) {
      return {
        _tag: "invalid",
        detail: `${MANIFEST_FILE} is not valid: ${decoded.detail}`,
      } satisfies LoadedMod;
    }
    if (manifest.id !== folder) {
      return {
        _tag: "invalid",
        detail: `${MANIFEST_FILE} id '${manifest.id.slice(0, 40)}' does not match the folder name.`,
      } satisfies LoadedMod;
    }
    return { _tag: "ok", manifest, root: root.value } satisfies LoadedMod;
  });

  const requireMod = Effect.fn("ModsService.requireMod")(function* (id: string) {
    const loaded = yield* loadMod(id).pipe(Effect.mapError(unreadable(id)));
    if (loaded._tag === "absent") return yield* new ModsError({ reason: "not-found", id });
    if (loaded._tag === "invalid") return yield* new ModsError({ reason: "invalid-manifest", id });
    return loaded;
  });

  const list: ModsService["Service"]["list"] = Effect.gen(function* () {
    const names = yield* noneOnNotFound(fileSystem.readDirectory(modsDir)).pipe(
      Effect.map(Option.getOrElse((): ReadonlyArray<string> => [])),
      Effect.catchTags({
        PlatformError: (error) =>
          Effect.logWarning("Could not read the mods folder.", { reason: error.reason._tag }).pipe(
            Effect.as([] as ReadonlyArray<string>),
          ),
      }),
    );
    const results = yield* Effect.forEach(
      names.filter((name) => !name.startsWith(".")).toSorted(),
      (name) =>
        loadMod(name).pipe(
          Effect.catchTags({
            PlatformError: () =>
              Effect.succeed({
                _tag: "invalid",
                detail: "The mod folder could not be read.",
              } satisfies LoadedMod),
          }),
          Effect.map((loaded) => ({ name, loaded })),
        ),
      { concurrency: 4 },
    );
    const mods: Array<ModManifest> = [];
    const problems: Array<ModProblem> = [];
    for (const { name, loaded } of results) {
      if (loaded._tag === "ok") mods.push(loaded.manifest);
      else if (loaded._tag === "invalid") {
        problems.push({ id: name.slice(0, 80), reason: loaded.detail });
      }
    }
    return { mods, problems };
  }).pipe(Effect.withSpan("ModsService.list"));

  const read = Effect.fn("ModsService.read")(function* (input: ModsReadInput) {
    yield* Effect.annotateCurrentSpan("modId", input.id);
    const { manifest, root } = yield* requireMod(input.id);
    const unreadableEntry = unreadable(input.id);
    const entry = yield* resolveReal(path.join(root, manifest.entry)).pipe(
      Effect.mapError(unreadableEntry),
    );
    if (Option.isNone(entry)) return yield* new ModsError({ reason: "not-found", id: input.id });
    // The entry may be a link: it counts only where it really points.
    if (!isInside(root, entry.value)) {
      return yield* new ModsError({ reason: "unsafe-entry", id: input.id });
    }
    const info = yield* fileSystem.stat(entry.value).pipe(Effect.mapError(unreadableEntry));
    if (info.type !== "File") return yield* new ModsError({ reason: "unsafe-entry", id: input.id });
    if (Number(info.size) > MOD_MAX_ENTRY_BYTES) {
      return yield* new ModsError({ reason: "too-large", id: input.id });
    }
    const bytes = yield* fileSystem.readFile(entry.value).pipe(Effect.mapError(unreadableEntry));
    if (bytes.byteLength > MOD_MAX_ENTRY_BYTES) {
      return yield* new ModsError({ reason: "too-large", id: input.id });
    }
    return { manifest, html: new TextDecoder().decode(bytes) };
  });

  const fetch = Effect.fn("ModsService.fetch")(function* (input: ModsFetchInput) {
    yield* Effect.annotateCurrentSpan("modId", input.id);
    const { manifest } = yield* requireMod(input.id);
    const target = parseUrl(input.url);
    const allowedOrigins = new Set(
      (manifest.connect ?? []).flatMap((origin) =>
        Option.match(parseUrl(origin), { onNone: () => [], onSome: (url) => [url.origin] }),
      ),
    );
    if (
      Option.isNone(target) ||
      target.value.protocol !== "https:" ||
      target.value.username !== "" ||
      target.value.password !== "" ||
      !allowedOrigins.has(target.value.origin)
    ) {
      return yield* new ModsError({ reason: "origin-not-allowed", id: input.id });
    }
    const url = target.value;
    // The host is the most a log or span may say about the call; the path and query can carry secrets.
    yield* Effect.annotateCurrentSpan("host", url.host);
    yield* Effect.logDebug("mods.fetch", { modId: input.id, host: url.host });

    const unreachable = () => new ModsError({ reason: "unreachable", id: input.id });
    const tooLarge = () => new ModsError({ reason: "too-large", id: input.id });
    const outcome = yield* Effect.gen(function* () {
      const response = yield* HttpClient.withScope(httpClient)
        .get(url, { headers: { accept: "*/*" } })
        .pipe(Effect.mapError(unreachable));
      // A redirect is handed back as it is: it could lead to an origin the mod may not call.
      if (response.status >= 300 && response.status < 400) {
        return { status: response.status, text: "" } satisfies ModsFetchResult;
      }
      const declared = Number(response.headers["content-length"]);
      if (Number.isFinite(declared) && declared > MOD_MAX_FETCH_TEXT_BYTES) {
        return yield* tooLarge();
      }
      const chunks: Array<Uint8Array> = [];
      let total = 0;
      let exceeded = false;
      yield* response.stream.pipe(
        Stream.takeWhile((chunk) => {
          total += chunk.byteLength;
          if (total > MOD_MAX_FETCH_TEXT_BYTES) {
            exceeded = true;
            return false;
          }
          chunks.push(chunk);
          return true;
        }),
        Stream.runDrain,
        Effect.mapError(unreachable),
      );
      if (exceeded) return yield* tooLarge();
      const body = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { status: response.status, text: new TextDecoder().decode(body) };
    }).pipe(
      Effect.scoped,
      // Nothing is sent but the request line: no cookies or credentials, and no hop to follow.
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "manual",
        credentials: "omit",
      }),
      // The client's own span would carry the full URL.
      Effect.withTracerEnabled(false),
      Effect.timeoutOption(FETCH_TIMEOUT),
    );
    if (Option.isNone(outcome)) return yield* new ModsError({ reason: "timeout", id: input.id });
    return outcome.value;
  });

  return ModsService.of({ list, read, fetch });
});

export const layer = Layer.effect(ModsService, make);
