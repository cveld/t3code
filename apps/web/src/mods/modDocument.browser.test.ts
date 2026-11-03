import { describe, expect, it } from "vite-plus/test";

import { buildModDocument, MOD_CONTENT_SECURITY_POLICY } from "./modDocument.ts";

const parse = (source: string) => new DOMParser().parseFromString(source, "text/html");

describe("buildModDocument in an HTML parser", () => {
  it.each([
    ["a full document", "<!doctype html><html><head><title>x</title></head><body>hi</body></html>"],
    ["a fragment", "<p>hi</p>"],
    ["a doctype with no head", "<!DOCTYPE html><body>hi</body>"],
    [
      "a comment that mentions the head",
      "<!-- <head> --><html><head></head><body>hi</body></html>",
    ],
  ])("makes the policy the first thing in the head of %s", (_name, html) => {
    const doc = parse(buildModDocument(html));
    const policy = doc.head.querySelector("meta[http-equiv='Content-Security-Policy']");

    expect(policy?.getAttribute("content")).toBe(MOD_CONTENT_SECURITY_POLICY);
    expect(doc.head.firstElementChild).toBe(policy);
    expect(doc.body.textContent).toContain("hi");
  });

  it("keeps the standards mode of a document that starts with a doctype", () => {
    expect(parse(buildModDocument("<!doctype html><body>x</body>")).compatMode).toBe("CSS1Compat");
  });
});
