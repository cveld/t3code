import type { ScopedThreadRef } from "@t3tools/contracts";

import { resolveThreadProjectKey, useThreadHistoryProjectKey } from "~/browserHistoryStore";

import {
  browserProfileIdForProject,
  useBrowserDefaults,
  type BrowserDefaults,
} from "./browserDefaults";

type ProfileDefaults = Pick<BrowserDefaults, "profiles" | "profileId" | "projectProfiles">;

/**
 * The profile a new tab of this thread opens in: its project's choice, else the
 * global default. Read it after the client settings have hydrated.
 */
export function resolveThreadBrowserProfileId(
  defaults: ProfileDefaults,
  threadRef: ScopedThreadRef,
): string {
  return browserProfileIdForProject(defaults, resolveThreadProjectKey(threadRef));
}

/** Reactive form of `resolveThreadBrowserProfileId`, for UI that compares a tab against it. */
export function useThreadBrowserProfileId(threadRef: ScopedThreadRef): string {
  const defaults = useBrowserDefaults();
  return browserProfileIdForProject(defaults, useThreadHistoryProjectKey(threadRef));
}
