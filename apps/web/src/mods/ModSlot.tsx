import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  clampModHeight,
  type EnvironmentId,
  type ModManifest,
  type ModSlot as ModSlotName,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { resolveBrowserDefaults } from "../browser/browserDefaults";
import { canOpenLinksInApp } from "../browser/browserLinkTarget";
import { openUrlInPreview } from "../browser/openFileInPreview";
import { recordVisitForThread } from "../browserHistoryStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import { useTheme } from "../hooks/useTheme";
import { readLocalApi } from "../localApi";
import { appAtomRegistry, subscribeAtomChanges } from "../rpc/atomRegistry";
import { useProject } from "../state/entities";
import { modFetch, modRead } from "../state/mods";
import { previewEnvironment } from "../state/preview";
import { useEnvironmentQuery } from "../state/query";
import { environmentThreadDetails } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { buildModDocument, MOD_SANDBOX } from "./modDocument";
import {
  appendDraftPrompt,
  parseModMessage,
  parseOpenableUrl,
  resolveModProfileId,
  type HostToModMessage,
  type ModThreadEntry,
} from "./modMessages";
import { buildModThreadEntries } from "./modThread";
import type { ModUsageSource } from "./modUsage";
import { useModUsage } from "./useModUsage";
import { useMods } from "./useMods";

const THREAD_DEBOUNCE_MS = 250;
const NO_ENTRIES: ReadonlyArray<ModThreadEntry> = [];

function failureMessage(failure: unknown): string {
  // Mod errors carry fixed text that names no address, so it is safe to hand back to the mod.
  return failure instanceof Error && failure.message.length > 0
    ? failure.message
    : // oxlint-disable-next-line t3code/no-untranslated-copy -- text handed to the sandboxed mod, not shown by the host
      "The request could not be completed.";
}

function postToFrame(frame: HTMLIFrameElement | null, message: HostToModMessage) {
  // A sandboxed document has an opaque origin, so "*" is the only target that reaches it.
  frame?.contentWindow?.postMessage(message, "*");
}

interface ModSlotProps {
  readonly slot: ModSlotName;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  /** A draft has no thread on the server yet, so there is nothing to send. */
  readonly isServerThread: boolean;
  /** Context size, token use and limits; a mod hears nothing about them when this is left out. */
  readonly usage?: ModUsageSource;
}

/** Renders every installed mod that declares `slot`, and nothing at all when there are none. */
export function ModSlot(props: ModSlotProps) {
  const mods = useMods(props.environmentId, props.slot);
  if (mods.length === 0) return null;
  return mods.map((mod) =>
    props.slot === "thread-details-side" ? (
      <ThreadDetailsSection
        key={mod.id}
        data-thread-details-mod
        headingId={`thread-details-mod-${mod.id}-heading`}
        title={mod.name}
      >
        <ModFrame mod={mod} {...props} />
      </ThreadDetailsSection>
    ) : (
      // The mod document is transparent and the timeline scrolls behind this slot, so it needs its own surface.
      <div key={mod.id} className="mb-1.5 overflow-hidden rounded-xl bg-card">
        <ModFrame mod={mod} {...props} />
      </div>
    ),
  );
}

function ModFrame({ mod, ...props }: ModSlotProps & { readonly mod: ModManifest }) {
  const { resolvedTheme } = useTheme();
  const project = useProject(scopeProjectRef(props.environmentId, props.projectId));
  const read = useEnvironmentQuery(
    modRead({ environmentId: props.environmentId, input: { id: mod.id } }),
  );
  const fetchForMod = useAtomCommand(modFetch, { reportFailure: false });
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const [reportedHeight, setReportedHeight] = useState<number | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  // The document the mod last said it is ready in; a reloaded document has not said it yet.
  const readyDocumentRef = useRef<string | null>(null);

  const html = read.data?.html;
  const srcDoc = html === undefined ? undefined : buildModDocument(html);
  const height = clampModHeight(reportedHeight ?? mod.height);
  const projectName = project?.title ?? null;
  const cwd = project?.workspaceRoot ?? null;
  const threadRef = props.isServerThread
    ? scopeThreadRef(props.environmentId, props.threadId)
    : null;

  const post = (message: HostToModMessage) => postToFrame(frameRef.current, message);
  const openExternal = (url: string) =>
    void readLocalApi()
      ?.shell.openExternal(url)
      .catch(() => undefined);
  // A tab of the thread's right panel; the normal browser takes over where that is not possible.
  const openInPane = async (url: string, profile?: string) => {
    if (threadRef !== null && canOpenLinksInApp(threadRef)) {
      // A mod may name the browser profile of the tab; anything unknown keeps the user's default.
      const defaults =
        profile === undefined ? undefined : await resolveBrowserDefaults().catch(() => undefined);
      const profileId =
        defaults === undefined ? undefined : resolveModProfileId(defaults.profiles, profile);
      const result = await openUrlInPreview({
        threadRef,
        url,
        openPreview,
        ...(profileId === undefined ? {} : { profileId }),
      });
      if (result._tag === "Success") {
        recordVisitForThread(threadRef, url);
        return;
      }
    }
    openExternal(url);
  };
  const sendContext = () =>
    post({
      type: "t3.context",
      slot: props.slot,
      threadId: props.threadId,
      projectName,
      cwd,
      theme: resolvedTheme,
    });
  const readEntries = () =>
    threadRef === null
      ? NO_ENTRIES
      : buildModThreadEntries(
          appAtomRegistry.get(environmentThreadDetails.visibleTurnItemsAtom(threadRef)),
        );
  const sendThread = () => post({ type: "t3.thread", entries: readEntries() });
  const { message: usageMessage, key: usageKey } = useModUsage(props.usage);
  const sendUsage = () => {
    if (usageMessage !== null) post(usageMessage);
  };

  const onModMessage = useEffectEvent((event: MessageEvent) => {
    const frame = frameRef.current;
    // Only the frame this component owns may talk to it; any other window is ignored.
    if (frame === null || frame.contentWindow === null || event.source !== frame.contentWindow) {
      return;
    }
    const message = parseModMessage(event.data);
    if (message === null) return;
    switch (message.type) {
      case "t3.ready":
        readyDocumentRef.current = srcDoc ?? null;
        sendContext();
        sendThread();
        sendUsage();
        return;
      case "t3.resize":
        setReportedHeight(clampModHeight(message.height));
        return;
      case "t3.open": {
        const url = parseOpenableUrl(message.url);
        if (url !== null) openExternal(url);
        return;
      }
      case "t3.openInPane": {
        const url = parseOpenableUrl(message.url);
        if (url !== null) void openInPane(url, message.profile);
        return;
      }
      case "t3.draftPrompt": {
        // A draft, not a send: the mod cannot make the agent do anything the person has not read first.
        if (threadRef === null) return;
        const store = useComposerDraftStore.getState();
        const existing = store.getComposerDraft(threadRef)?.prompt ?? "";
        store.setPrompt(threadRef, appendDraftPrompt(existing, message.text));
        return;
      }
      case "t3.fetch": {
        const requestId = message.requestId;
        void fetchForMod({
          environmentId: props.environmentId,
          input: { id: mod.id, url: message.url },
        }).then((result) =>
          post(
            result._tag === "Success"
              ? {
                  type: "t3.fetch.result",
                  requestId,
                  status: result.value.status,
                  text: result.value.text,
                }
              : {
                  type: "t3.fetch.error",
                  requestId,
                  message: failureMessage(squashAtomCommandFailure(result)),
                },
          ),
        );
        return;
      }
    }
  });

  // A layout effect, so the listener is there before the frame's document starts and can say t3.ready.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for postMessage from the mod's sandboxed frame, which only a window listener can receive
  useLayoutEffect(() => {
    const listener = (event: MessageEvent) => onModMessage(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  const pushThread = useEffectEvent(() => {
    if (srcDoc !== undefined && readyDocumentRef.current === srcDoc) sendThread();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the changed thread context into the mod's frame
  useEffect(() => {
    if (srcDoc === undefined || readyDocumentRef.current !== srcDoc) return;
    postToFrame(frameRef.current, {
      type: "t3.context",
      slot: props.slot,
      threadId: props.threadId,
      projectName,
      cwd,
      theme: resolvedTheme,
    });
    // A mod starts over when the thread changes, and the subscription below only reports later changes,
    // so without this a thread that is already loaded stays empty until its next message.
    pushThread();
  }, [props.slot, props.threadId, projectName, cwd, resolvedTheme, srcDoc]);

  const pushUsage = useEffectEvent(() => {
    if (srcDoc !== undefined && readyDocumentRef.current === srcDoc) sendUsage();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the changed usage figures into the mod's frame
  useEffect(() => {
    if (usageKey !== null) pushUsage();
  }, [usageKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- streams the thread's text into the mod's frame from the atom registry, outside React's render
  useEffect(() => {
    if (!props.isServerThread) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeAtomChanges(
      environmentThreadDetails.visibleTurnItemsAtom(
        scopeThreadRef(props.environmentId, props.threadId),
      ),
      () => {
        // Streaming text changes this many times a second; the mod needs the settled picture.
        clearTimeout(timer);
        timer = setTimeout(() => pushThread(), THREAD_DEBOUNCE_MS);
      },
    );
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [props.environmentId, props.threadId, props.isServerThread]);

  if (srcDoc === undefined) return null;
  return (
    <iframe
      ref={frameRef}
      title={mod.name}
      sandbox={MOD_SANDBOX}
      srcDoc={srcDoc}
      className="block w-full border-0"
      style={{ height }}
    />
  );
}
