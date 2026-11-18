import { describe, expect, it } from "vite-plus/test";

import { buildModDocument, MOD_CONTENT_SECURITY_POLICY } from "./modDocument.ts";

describe("buildModDocument", () => {
  it("allows only inline script and style and data images, and no network", () => {
    expect(MOD_CONTENT_SECURITY_POLICY).toContain("default-src 'none'");
    expect(MOD_CONTENT_SECURITY_POLICY).toContain("script-src 'unsafe-inline'");
    expect(MOD_CONTENT_SECURITY_POLICY).toContain("img-src data:");
    expect(MOD_CONTENT_SECURITY_POLICY).not.toContain("connect-src");
  });

  it("puts the policy before everything the mod wrote, after a doctype", () => {
    expect(buildModDocument("<p>hi</p>")).toMatch(/^<meta http-equiv="Content-Security-Policy"/);
    expect(buildModDocument("  <!DOCTYPE html><p>hi</p>")).toMatch(
      /^<!doctype html><meta http-equiv="Content-Security-Policy"[^>]*><p>hi<\/p>$/,
    );
  });
});
