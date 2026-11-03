// @effect-diagnostics nodeBuiltinImport:off - a junction can only be made with the native fs.
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { MOD_MAX_ENTRY_BYTES, MOD_MAX_FETCH_TEXT_BYTES } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ModsService from "./ModsService.ts";

interface SeenRequest {
  readonly init: globalThis.RequestInit | undefined;
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

type Responder = (request: SeenRequest) => Effect.Effect<Response>;

const respondWith =
  (init: () => Response): Responder =>
  () =>
    Effect.sync(init);

const setup = (responder: Responder = respondWith(() => new Response("{}", { status: 200 }))) => {
  const requests: Array<SeenRequest> = [];
  const httpClient = HttpClient.make((request, url, _signal, fiber) => {
    const seen = {
      init: Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit),
      method: request.method,
      url: url.href,
      headers: request.headers,
    };
    requests.push(seen);
    return responder(seen).pipe(
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
    );
  });
  const layer = ModsService.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mods-" })),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, httpClient)),
    Layer.provideMerge(NodeServices.layer),
  );
  return { requests, layer };
};

const writeMod = Effect.fn("test.writeMod")(function* (
  folder: string,
  files: Readonly<Record<string, string>>,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(config.baseDir, "mods", folder);
  yield* fileSystem.makeDirectory(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    yield* fileSystem.writeFileString(path.join(dir, name), content);
  }
  return dir;
});

const manifest = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: "demo",
    name: "Demo",
    slots: ["composer-above"],
    connect: ["https://ledger.example.com"],
    ...overrides,
  });

const failureOf = <A>(effect: Effect.Effect<A, { readonly reason: string }>) =>
  effect.pipe(Effect.match({ onFailure: (error) => error.reason, onSuccess: () => "succeeded" }));

describe("ModsService.list", () => {
  it.effect("reports every broken mod folder as a problem and still lists the good ones", () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* writeMod("demo", { "mod.json": manifest(), "index.html": "<p>hi</p>" });
      yield* writeMod("bad-json", { "mod.json": "{ nope" });
      yield* writeMod("mismatch", { "mod.json": manifest({ id: "other" }) });
      yield* writeMod("no-manifest", { "index.html": "x" });
      yield* writeMod("Not_A_Slug", { "mod.json": manifest({ id: "not-a-slug" }) });
      yield* writeMod("escape", {
        "mod.json": manifest({ id: "escape", entry: "../secret.html" }),
      });
      yield* writeMod("absolute", {
        "mod.json": manifest({ id: "absolute", entry: "/etc/passwd" }),
      });

      const result = yield* mods.list;

      assert.deepStrictEqual(
        result.mods.map((entry) => entry.id),
        ["demo"],
      );
      assert.strictEqual(result.mods[0]?.entry, "index.html");
      assert.deepStrictEqual(result.problems.map((problem) => problem.id).toSorted(), [
        "Not_A_Slug",
        "absolute",
        "bad-json",
        "escape",
        "mismatch",
        "no-manifest",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("lists nothing when no mods folder exists", () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      assert.deepStrictEqual(yield* mods.list, { mods: [], problems: [] });
    }).pipe(Effect.provide(layer));
  });
});

describe("ModsService.read", () => {
  it.effect("returns the manifest and the entry file", () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* writeMod("demo", { "mod.json": manifest(), "index.html": "<p>hi</p>" });

      const result = yield* mods.read({ id: "demo" });

      assert.strictEqual(result.html, "<p>hi</p>");
      assert.strictEqual(result.manifest.name, "Demo");
    }).pipe(Effect.provide(layer));
  });

  it.effect("rejects an id that is not a slug or does not match its folder", () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* writeMod("mismatch", { "mod.json": manifest({ id: "other" }), "index.html": "x" });

      assert.strictEqual(yield* failureOf(mods.read({ id: "../demo" })), "not-found");
      assert.strictEqual(yield* failureOf(mods.read({ id: "missing" })), "not-found");
      assert.strictEqual(yield* failureOf(mods.read({ id: "mismatch" })), "invalid-manifest");
    }).pipe(Effect.provide(layer));
  });

  it.effect("rejects an entry that is a link out of the mod folder", () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const outside = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-mods-outside-" });
      yield* fileSystem.writeFileString(path.join(outside, "mod.html"), "secret");
      const dir = yield* writeMod("linked", {
        "mod.json": manifest({ id: "linked" }),
      });
      // A junction works without privileges on Windows; elsewhere it is a plain directory symlink.
      NodeFS.symlinkSync(outside, path.join(dir, "index.html"), "junction");

      assert.strictEqual(yield* failureOf(mods.read({ id: "linked" })), "unsafe-entry");
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("rejects an entry file larger than the cap", () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* writeMod("big", {
        "mod.json": manifest({ id: "big" }),
        "index.html": "x".repeat(MOD_MAX_ENTRY_BYTES + 1),
      });
      yield* writeMod("just-fits", {
        "mod.json": manifest({ id: "just-fits" }),
        "index.html": "x".repeat(MOD_MAX_ENTRY_BYTES),
      });

      assert.strictEqual(yield* failureOf(mods.read({ id: "big" })), "too-large");
      assert.strictEqual((yield* mods.read({ id: "just-fits" })).html.length, MOD_MAX_ENTRY_BYTES);
    }).pipe(Effect.provide(layer));
  });
});

describe("ModsService.fetch", () => {
  const installDemo = writeMod("demo", { "mod.json": manifest(), "index.html": "x" });

  it.effect("calls an allowed origin with a bare GET and returns status and text", () => {
    const { requests, layer } = setup(
      respondWith(() => new Response('{"rows":[]}', { status: 200 })),
    );
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* installDemo;

      const result = yield* mods.fetch({
        id: "demo",
        url: "https://ledger.example.com/api/ledger?q=AB%2321679&kind=item",
      });

      assert.deepStrictEqual(result, { status: 200, text: '{"rows":[]}' });
      assert.lengthOf(requests, 1);
      assert.strictEqual(requests[0]?.method, "GET");
      assert.strictEqual(
        requests[0]?.url,
        "https://ledger.example.com/api/ledger?q=AB%2321679&kind=item",
      );
      assert.isUndefined(requests[0]?.headers.cookie);
      assert.isUndefined(requests[0]?.headers.authorization);
    }).pipe(Effect.provide(layer));
  });

  it.effect("returns the status and body of a non-2xx answer", () => {
    const { layer } = setup(respondWith(() => new Response("nope", { status: 503 })));
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* installDemo;

      const result = yield* mods.fetch({ id: "demo", url: "https://ledger.example.com/x" });

      assert.deepStrictEqual(result, { status: 503, text: "nope" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses an origin outside the mod's connect list without calling it", () => {
    const { requests, layer } = setup();
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* installDemo;

      for (const url of [
        "https://evil.example.com/x",
        "https://ledger.example.com.evil.com/x",
        "https://ledger.example.com:8443/x",
        "https://user:pw@ledger.example.com/x",
        "not a url",
      ]) {
        assert.strictEqual(yield* failureOf(mods.fetch({ id: "demo", url })), "origin-not-allowed");
      }
      assert.lengthOf(requests, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses a mod without a connect list and the http scheme", () => {
    const { requests, layer } = setup();
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* installDemo;
      yield* writeMod("quiet", { "mod.json": manifest({ id: "quiet", connect: undefined }) });

      assert.strictEqual(
        yield* failureOf(mods.fetch({ id: "demo", url: "http://ledger.example.com/x" })),
        "origin-not-allowed",
      );
      assert.strictEqual(
        yield* failureOf(mods.fetch({ id: "quiet", url: "https://ledger.example.com/x" })),
        "origin-not-allowed",
      );
      assert.lengthOf(requests, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("hands a redirect back without following it", () => {
    const { requests, layer } = setup(
      respondWith(
        () =>
          new Response("moved", {
            status: 302,
            headers: { location: "https://evil.example.com/" },
          }),
      ),
    );
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* installDemo;

      const result = yield* mods.fetch({ id: "demo", url: "https://ledger.example.com/x" });

      assert.deepStrictEqual(result, { status: 302, text: "" });
      assert.lengthOf(requests, 1);
      // The client only stops at a redirect when told to; the origin check cannot see later hops.
      assert.strictEqual(requests[0]?.init?.redirect, "manual");
      assert.strictEqual(requests[0]?.init?.credentials, "omit");
    }).pipe(Effect.provide(layer));
  });

  it.effect("fails when the answer is larger than the cap", () => {
    const { layer } = setup(
      respondWith(() => new Response("x".repeat(MOD_MAX_FETCH_TEXT_BYTES + 1), { status: 200 })),
    );
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* installDemo;

      assert.strictEqual(
        yield* failureOf(mods.fetch({ id: "demo", url: "https://ledger.example.com/x" })),
        "too-large",
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps an answer that exactly fits the cap", () => {
    const { layer } = setup(
      respondWith(() => new Response("x".repeat(MOD_MAX_FETCH_TEXT_BYTES), { status: 200 })),
    );
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* installDemo;

      const result = yield* mods.fetch({ id: "demo", url: "https://ledger.example.com/x" });

      assert.strictEqual(result.text.length, MOD_MAX_FETCH_TEXT_BYTES);
    }).pipe(Effect.provide(layer));
  });

  it.effect("gives up after 5 seconds", () => {
    return Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const { layer } = setup(() =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      );
      return yield* Effect.gen(function* () {
        const mods = yield* ModsService.ModsService;
        yield* installDemo;

        const attempt = yield* failureOf(
          mods.fetch({ id: "demo", url: "https://ledger.example.com/x" }),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* TestClock.adjust("5 seconds");

        assert.strictEqual(yield* Fiber.join(attempt), "timeout");
      }).pipe(Effect.provide(layer));
    });
  });

  it.effect("reports a transport failure as unreachable", () => {
    const requests: Array<unknown> = [];
    const httpClient = HttpClient.make((request) => {
      requests.push(request.url);
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request }),
        }),
      );
    });
    const layer = ModsService.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mods-" })),
      Layer.provide(Layer.succeed(HttpClient.HttpClient, httpClient)),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const mods = yield* ModsService.ModsService;
      yield* installDemo;

      assert.strictEqual(
        yield* failureOf(mods.fetch({ id: "demo", url: "https://ledger.example.com/x" })),
        "unreachable",
      );
    }).pipe(Effect.provide(layer));
  });
});
