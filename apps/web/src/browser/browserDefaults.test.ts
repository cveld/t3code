import { describe, expect, it, vi } from "vite-plus/test";
import { DEFAULT_BROWSER_PROFILE_ID, INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";

const settings = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("~/hooks/useSettings", () => ({
  getClientSettings: () => settings.current,
  useClientSettings: () => undefined,
  ensureClientSettingsHydrated: vi.fn(async () => undefined),
}));

const { browserProfileIdForProject, getBrowserDefaults } = await import("./browserDefaults");

const withDefaultProfile = (browserDefaultProfileId: string) => {
  settings.current = {
    browserDefaultViewport: { _tag: "fill" },
    browserDefaultZoomFactor: 1,
    browserDefaultAppearance: "system",
    browserAutoShowFloatingPreview: true,
    browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
    browserDefaultProfileId,
  };
  return getBrowserDefaults();
};

describe("getBrowserDefaults profile resolution", () => {
  it("refuses incognito as the default", () => {
    expect(withDefaultProfile(INCOGNITO_BROWSER_PROFILE_ID).profileId).toBe(
      DEFAULT_BROWSER_PROFILE_ID,
    );
  });
});

describe("browserProfileIdForProject", () => {
  const defaults = {
    profiles: [
      { id: DEFAULT_BROWSER_PROFILE_ID, name: "Default", kind: "persistent" as const },
      { id: "novulo", name: "Novulo", kind: "persistent" as const },
      { id: "igh", name: "IGH", kind: "persistent" as const },
      { id: INCOGNITO_BROWSER_PROFILE_ID, name: "Incognito", kind: "incognito" as const },
    ],
    profileId: DEFAULT_BROWSER_PROFILE_ID,
    projectProfiles: { "project-novulo": "novulo", "project-igh": "igh", broken: "gone" },
  };

  it("uses the profile chosen for the project", () => {
    expect(browserProfileIdForProject(defaults, "project-novulo")).toBe("novulo");
    expect(browserProfileIdForProject(defaults, "project-igh")).toBe("igh");
  });

  it("falls back to the global default without a choice or project", () => {
    expect(browserProfileIdForProject(defaults, "other")).toBe(DEFAULT_BROWSER_PROFILE_ID);
    expect(browserProfileIdForProject(defaults, null)).toBe(DEFAULT_BROWSER_PROFILE_ID);
    expect(browserProfileIdForProject(defaults, undefined)).toBe(DEFAULT_BROWSER_PROFILE_ID);
  });

  it("falls back when the chosen profile was deleted or is incognito", () => {
    expect(browserProfileIdForProject(defaults, "broken")).toBe(DEFAULT_BROWSER_PROFILE_ID);
    expect(
      browserProfileIdForProject(
        { ...defaults, projectProfiles: { p: INCOGNITO_BROWSER_PROFILE_ID } },
        "p",
      ),
    ).toBe(DEFAULT_BROWSER_PROFILE_ID);
  });
});
