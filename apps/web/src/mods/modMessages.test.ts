import { describe, expect, it } from "vite-plus/test";

import {
  appendDraftPrompt,
  parseModMessage,
  parseOpenableUrl,
  resolveModProfileId,
} from "./modMessages.ts";

describe("parseModMessage", () => {
  it.each([
    [{ type: "t3.ready" }],
    [{ type: "t3.resize", height: 80 }],
    [{ type: "t3.fetch", requestId: "1", url: "https://ledger.example.com/x" }],
    [{ type: "t3.open", url: "https://example.com" }],
    [{ type: "t3.openInPane", url: "https://example.com" }],
    [{ type: "t3.openInPane", url: "https://example.com", profile: "IGH" }],
    [{ type: "t3.draftPrompt", text: "Record PR 2884 in the ledger." }],
  ])("accepts %j", (message) => {
    expect(parseModMessage(message)).toEqual(message);
  });

  it.each([
    ["a non-object", "t3.ready"],
    ["null", null],
    ["an unknown type", { type: "t3.eval", code: "1" }],
    ["a resize without a number", { type: "t3.resize", height: "80" }],
    ["a resize that is not finite", { type: "t3.resize", height: Number.POSITIVE_INFINITY }],
    ["a fetch without a request id", { type: "t3.fetch", url: "https://example.com" }],
    ["a fetch url that is not text", { type: "t3.fetch", requestId: "1", url: 5 }],
    ["an oversized url", { type: "t3.open", url: `https://example.com/${"x".repeat(3_000)}` }],
    [
      "an oversized pane url",
      { type: "t3.openInPane", url: `https://example.com/${"x".repeat(3_000)}` },
    ],
    ["a pane open without a url", { type: "t3.openInPane" }],
    [
      "a pane profile that is not text",
      { type: "t3.openInPane", url: "https://example.com", profile: 5 },
    ],
    [
      "an oversized pane profile",
      { type: "t3.openInPane", url: "https://example.com", profile: "x".repeat(65) },
    ],
    ["an empty draft", { type: "t3.draftPrompt", text: "" }],
    ["an oversized draft", { type: "t3.draftPrompt", text: "x".repeat(4_001) }],
    ["a draft that is not text", { type: "t3.draftPrompt", text: 5 }],
  ])("ignores %s", (_name, message) => {
    expect(parseModMessage(message)).toBeNull();
  });
});

describe("parseOpenableUrl", () => {
  it("passes https urls only", () => {
    expect(parseOpenableUrl("https://dev.azure.com/o/p/_workitems/edit/1")).toBe(
      "https://dev.azure.com/o/p/_workitems/edit/1",
    );
    for (const url of [
      "http://example.com",
      "javascript:alert(1)",
      "file:///C:/secret.txt",
      "data:text/html,x",
      "https://user:pw@example.com",
      "not a url",
      "",
    ]) {
      expect(parseOpenableUrl(url)).toBeNull();
    }
  });
});

describe("appendDraftPrompt", () => {
  it("starts an empty composer with the draft", () => {
    expect(appendDraftPrompt("", "Record PR 2884.")).toBe("Record PR 2884.");
    expect(appendDraftPrompt("  \n", "Record PR 2884.")).toBe("Record PR 2884.");
  });

  it("puts the draft below what the person already typed", () => {
    expect(appendDraftPrompt("Fix the pipeline.\n", "Record PR 2884.")).toBe(
      "Fix the pipeline.\n\nRecord PR 2884.",
    );
  });
});

describe("resolveModProfileId", () => {
  const profiles = [
    { id: "default", name: "Default", kind: "persistent" },
    { id: "incognito", name: "Incognito", kind: "incognito" },
    { id: "profile-1", name: "IGH", kind: "persistent" },
    { id: "profile-2", name: "Novulo", kind: "persistent" },
  ];

  it("finds a persistent profile by id or by name in any case", () => {
    expect(resolveModProfileId(profiles, "profile-2")).toBe("profile-2");
    expect(resolveModProfileId(profiles, "igh")).toBe("profile-1");
    expect(resolveModProfileId(profiles, "  Novulo ")).toBe("profile-2");
    expect(resolveModProfileId(profiles, "Default")).toBe("default");
  });

  it("leaves the choice to the user's default for anything it cannot honour", () => {
    expect(resolveModProfileId(profiles, undefined)).toBeUndefined();
    expect(resolveModProfileId(profiles, "")).toBeUndefined();
    expect(resolveModProfileId(profiles, "Medacc")).toBeUndefined();
    expect(resolveModProfileId(profiles, "Incognito")).toBeUndefined();
    expect(resolveModProfileId(profiles, "incognito")).toBeUndefined();
  });
});
