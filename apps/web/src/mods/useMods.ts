import type { EnvironmentId, ModManifest, ModSlot } from "@t3tools/contracts";
import { useEffect, useEffectEvent } from "react";

import { modsList } from "../state/mods";
import { useEnvironmentQuery } from "../state/query";

const NO_MODS: ReadonlyArray<ModManifest> = [];

/** The mods installed on `environmentId` that declare `slot`. A failing list means no mods. */
export function useMods(environmentId: EnvironmentId, slot: ModSlot): ReadonlyArray<ModManifest> {
  const query = useEnvironmentQuery(modsList({ environmentId, input: {} }));
  const refresh = useEffectEvent(() => query.refresh());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installing a mod happens outside the app, so the list is read again when the window regains focus
  useEffect(() => {
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  const mods = query.data?.mods;
  return mods === undefined ? NO_MODS : mods.filter((mod) => mod.slots.includes(slot));
}
