import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const modsList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:mods:list",
  tag: WS_METHODS.modsList,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
});

export const modRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:mods:read",
  tag: WS_METHODS.modsRead,
  staleTimeMs: 60_000,
  idleTtlMs: 60_000,
});

export const modFetch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:mods:fetch",
  tag: WS_METHODS.modsFetch,
  // A mod looks up several items at once; each answer belongs to its own request.
  concurrency: { mode: "parallel" },
});
