import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { clampModHeight, ModManifest, ModsFetchInput } from "./mods.ts";

const decodeManifest = Schema.decodeUnknownExit(ModManifest);
const base = { id: "session-items", name: "Session items", slots: ["composer-above"] };

describe("ModManifest", () => {
  it("defaults the entry file", () => {
    const exit = decodeManifest(base);
    expect(Exit.isSuccess(exit) && exit.value.entry).toBe("index.html");
  });

  it.each([
    ["an id that is not a slug", { ...base, id: "Session Items" }],
    ["an id that starts with a dash", { ...base, id: "-x" }],
    ["an id longer than 40 characters", { ...base, id: "a".repeat(41) }],
    ["no slots", { ...base, slots: [] }],
    ["an unknown slot", { ...base, slots: ["sidebar"] }],
    ["an entry with a path separator", { ...base, entry: "sub/index.html" }],
    ["an entry with a backslash", { ...base, entry: "sub\\index.html" }],
    ["a parent-folder entry", { ...base, entry: "..index.html" }],
    ["an absolute entry", { ...base, entry: "/etc/passwd" }],
    ["an http connect origin", { ...base, connect: ["http://example.com"] }],
    ["a connect origin with a path", { ...base, connect: ["https://example.com/api"] }],
    ["a connect origin with credentials", { ...base, connect: ["https://user@example.com"] }],
    ["more than 8 connect origins", { ...base, connect: Array(9).fill("https://example.com") }],
  ])("rejects %s", (_name, input) => {
    expect(Exit.isFailure(decodeManifest(input))).toBe(true);
  });

  it("accepts https origins with a port and the localhost tld", () => {
    const exit = decodeManifest({
      ...base,
      connect: ["https://ighdashboard.localhost", "https://example.com:8443"],
    });
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("clamps the height to 40..600 and defaults it to 120", () => {
    expect(clampModHeight(undefined)).toBe(120);
    expect(clampModHeight(5)).toBe(40);
    expect(clampModHeight(5_000)).toBe(600);
    expect(clampModHeight(44.4)).toBe(44);
  });
});

describe("ModsFetchInput", () => {
  it("bounds the url length", () => {
    const decode = Schema.decodeUnknownExit(ModsFetchInput);
    expect(Exit.isSuccess(decode({ id: "a", url: "https://example.com/x" }))).toBe(true);
    expect(
      Exit.isFailure(decode({ id: "a", url: `https://example.com/${"x".repeat(3_000)}` })),
    ).toBe(true);
  });
});
