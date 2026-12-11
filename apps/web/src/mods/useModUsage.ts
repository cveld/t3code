import { useNowMinute } from "../hooks/useNowMinute";
import type { ModUsageMessage } from "./modMessages.ts";
import { buildModUsage, type ModUsageSource } from "./modUsage.ts";

/**
 * The usage message for a mod, and a key that changes only when what it says changes: the source is
 * rebuilt on every render of the chat, so the key is what tells a real change from a re-render.
 */
export function useModUsage(source: ModUsageSource | undefined): {
  readonly message: ModUsageMessage | null;
  readonly key: string | null;
} {
  // Limit windows only matter to the minute, so the clock ticks once a minute and no faster.
  const nowMinute = useNowMinute();
  const message =
    source === undefined ? null : buildModUsage(source, Date.parse(`${nowMinute}:00Z`));
  return { message, key: message === null ? null : JSON.stringify(message) };
}
