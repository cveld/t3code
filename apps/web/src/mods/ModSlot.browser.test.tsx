import { ModsError, type ModManifest } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { useComposerDraftStore } from "../composerDraftStore";
import { render } from "../../test/render";
import { ModSlot } from "./ModSlot";

const mock = vi.hoisted(() => ({
  mods: [] as unknown[],
  html: "",
  fetched: [] as Array<{ id: string; url: string }>,
  fetchFails: false,
  opened: [] as string[],
  panes: [] as string[],
  paneProfiles: [] as Array<string | undefined>,
  paneAvailable: true,
  paneFails: false,
}));

vi.mock("./useMods", () => ({ useMods: () => mock.mods }));
vi.mock("../state/mods", () => ({ modRead: () => null, modFetch: {} }));
vi.mock("../state/query", () => ({ useEnvironmentQuery: () => ({ data: { html: mock.html } }) }));
vi.mock("../state/entities", () => ({
  useProject: () => ({ title: "igh-app", workspaceRoot: "C:\\git\\igh\\app" }),
}));
vi.mock("../hooks/useTheme", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: () => async (target: { input: { id: string; url: string } }) => {
    mock.fetched.push(target.input);
    return mock.fetchFails
      ? AsyncResult.failure(Cause.fail(new ModsError({ reason: "origin-not-allowed", id: "demo" })))
      : { _tag: "Success", value: { status: 200, text: "ok" } };
  },
}));
vi.mock("../state/preview", () => ({ previewEnvironment: { open: {} } }));
vi.mock("../browserHistoryStore", () => ({ recordVisitForThread: () => undefined }));
vi.mock("../browser/browserDefaults", () => ({
  resolveBrowserDefaults: async () => ({
    profiles: [
      { id: "default", name: "Default", kind: "persistent" },
      { id: "profile-igh", name: "IGH", kind: "persistent" },
    ],
  }),
}));
vi.mock("../browser/browserLinkTarget", () => ({ canOpenLinksInApp: () => mock.paneAvailable }));
vi.mock("../browser/openFileInPreview", () => ({
  openUrlInPreview: async (input: { url: string; profileId?: string }) => {
    mock.panes.push(input.url);
    mock.paneProfiles.push(input.profileId);
    return mock.paneFails ? { _tag: "Failure" } : { _tag: "Success" };
  },
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({
    shell: {
      openExternal: async (url: string) => {
        mock.opened.push(url);
      },
    },
  }),
}));

const manifest = {
  id: "demo",
  name: "Demo mod",
  slots: ["composer-above"],
  entry: "index.html",
  height: 44,
} as unknown as ModManifest;

// The mod tells the host what it received by asking for a url that carries it.
const ECHO_MOD = `<!doctype html><body><script>
  addEventListener("message", (event) => {
    if (event.data.type === "t3.context" || event.data.type === "t3.thread") {
      parent.postMessage({ type: "t3.fetch", requestId: "echo", url: "https://echo.invalid/?" + encodeURIComponent(JSON.stringify(event.data)) }, "*");
    }
  });
  parent.postMessage({ type: "t3.ready" }, "*");
</script></body>`;

function setup(html = ECHO_MOD, mods: unknown[] = [manifest]) {
  mock.mods = mods;
  mock.html = html;
  mock.fetched = [];
  mock.opened = [];
  mock.panes = [];
  mock.paneProfiles = [];
  mock.paneAvailable = true;
  mock.paneFails = false;
  mock.fetchFails = false;
}

const slot = (
  <ModSlot
    slot="composer-above"
    environmentId={"env-1" as never}
    threadId={"thread-1" as never}
    projectId={"project-1" as never}
    isServerThread={false}
  />
);

const serverSlot = (
  <ModSlot
    slot="composer-above"
    environmentId={"env-1" as never}
    threadId={"thread-1" as never}
    projectId={"project-1" as never}
    isServerThread
  />
);

const OPEN_IN_PANE_MOD = `<body><script>
  parent.postMessage({ type: "t3.openInPane", url: "javascript:alert(1)" }, "*");
  parent.postMessage({ type: "t3.openInPane", url: "https://example.atlassian.net/browse/NC-14" }, "*");
</script></body>`;

const echoed = (type: string) =>
  mock.fetched
    .map((entry) => JSON.parse(decodeURIComponent(entry.url.split("?")[1] ?? "null")))
    .filter((message) => message?.type === type);

it("renders nothing, not even a wrapper, when no mod is installed", async () => {
  setup(ECHO_MOD, []);
  await using screen = await render(slot, { router: false });

  expect(screen.container.childElementCount).toBe(0);
});

it("renders one sandboxed frame without same-origin access and with the policy first", async () => {
  setup();
  await using screen = await render(slot, { router: false });

  const frame = screen.container.querySelector("iframe");
  expect(screen.container.querySelectorAll("iframe")).toHaveLength(1);
  expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame?.getAttribute("srcdoc")).toMatch(
    /^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'/,
  );
  expect(frame?.style.height).toBe("44px");
});

it("answers t3.ready with the context and the thread", async () => {
  setup();
  await using _screen = await render(slot, { router: false });

  await vi.waitFor(() => expect(echoed("t3.thread")).toHaveLength(1));
  expect(echoed("t3.thread")[0]).toEqual({ type: "t3.thread", entries: [] });
  expect(echoed("t3.context")[0]).toEqual({
    type: "t3.context",
    slot: "composer-above",
    threadId: "thread-1",
    projectName: "igh-app",
    cwd: "C:\\git\\igh\\app",
    theme: "dark",
  });
});

it("sends the thread again after the context moves to another thread", async () => {
  setup();
  const other = (
    <ModSlot
      slot="composer-above"
      environmentId={"env-1" as never}
      threadId={"thread-2" as never}
      projectId={"project-1" as never}
      isServerThread
    />
  );
  await using screen = await render(serverSlot, { router: false });
  await vi.waitFor(() => expect(echoed("t3.thread")).toHaveLength(1));

  await screen.rerender(other);

  // The mod resets on a new thread id, so it needs the entries of the new thread right behind the context.
  await vi.waitFor(() => expect(echoed("t3.thread")).toHaveLength(2));
  const contexts = echoed("t3.context");
  expect(contexts.at(-1)).toMatchObject({ type: "t3.context", threadId: "thread-2" });
});

it("ignores messages that do not come from its own frame", async () => {
  setup();
  await using _screen = await render(slot, { router: false });

  window.postMessage({ type: "t3.fetch", requestId: "1", url: "https://evil.invalid/" }, "*");
  window.postMessage({ type: "t3.open", url: "https://evil.invalid/" }, "*");
  // The frame's own traffic is the marker that the earlier messages have been delivered.
  await vi.waitFor(() => expect(echoed("t3.thread")).toHaveLength(1));

  expect(mock.fetched.some((entry) => entry.url.startsWith("https://evil.invalid"))).toBe(false);
  expect(mock.opened).toEqual([]);
});

it("resizes to what the mod asks, within 40 to 600 px", async () => {
  setup(
    `<body><script>
      parent.postMessage({ type: "t3.resize", height: 5000 }, "*");
    </script></body>`,
  );
  await using screen = await render(slot, { router: false });

  await vi.waitFor(() =>
    expect(screen.container.querySelector("iframe")?.style.height).toBe("600px"),
  );
});

it("opens https links in the browser and drops every other scheme", async () => {
  setup(
    `<body><script>
      parent.postMessage({ type: "t3.open", url: "javascript:alert(1)" }, "*");
      parent.postMessage({ type: "t3.open", url: "file:///C:/secret.txt" }, "*");
      parent.postMessage({ type: "t3.open", url: "https://dev.azure.com/o/p/_workitems/edit/1" }, "*");
    </script></body>`,
  );
  await using _screen = await render(slot, { router: false });

  await vi.waitFor(() => expect(mock.opened).toHaveLength(1));
  expect(mock.opened).toEqual(["https://dev.azure.com/o/p/_workitems/edit/1"]);
});

it("answers a refused t3.fetch with the error, and a granted one with status and text", async () => {
  setup(
    `<body><script>
      addEventListener("message", (event) => {
        const m = event.data;
        if (m.type === "t3.fetch.result" || m.type === "t3.fetch.error") {
          parent.postMessage({ type: "t3.open", url: "https://echo.invalid/?" + encodeURIComponent(JSON.stringify(m)) }, "*");
        }
      });
      parent.postMessage({ type: "t3.fetch", requestId: "r1", url: "https://ledger.example.com/x" }, "*");
    </script></body>`,
  );
  mock.fetchFails = true;
  await using _refused = await render(slot, { router: false });
  await vi.waitFor(() => expect(mock.opened).toHaveLength(1));
  expect(JSON.parse(decodeURIComponent(mock.opened[0]!.split("?")[1]!))).toEqual({
    type: "t3.fetch.error",
    requestId: "r1",
    message: "The mod 'demo' may not call that address.",
  });

  mock.fetchFails = false;
  mock.opened = [];
  await using _granted = await render(slot, { router: false });
  await vi.waitFor(() => expect(mock.opened).toHaveLength(1));
  expect(JSON.parse(decodeURIComponent(mock.opened[0]!.split("?")[1]!))).toEqual({
    type: "t3.fetch.result",
    requestId: "r1",
    status: 200,
    text: "ok",
  });
});

it("opens an https link in a tab of the thread's panel and drops every other scheme", async () => {
  setup(OPEN_IN_PANE_MOD);
  await using _screen = await render(serverSlot, { router: false });

  await vi.waitFor(() => expect(mock.panes).toHaveLength(1));
  expect(mock.panes).toEqual(["https://example.atlassian.net/browse/NC-14"]);
  expect(mock.opened).toEqual([]);
});

const PROFILE_MOD = `<body><script>
  parent.postMessage({ type: "t3.openInPane", url: "https://example.atlassian.net/browse/NC-1", profile: "igh" }, "*");
  parent.postMessage({ type: "t3.openInPane", url: "https://example.atlassian.net/browse/NC-2", profile: "Unknown" }, "*");
</script></body>`;

it("opens a pane link in the browser profile the mod names, and in the default one for an unknown name", async () => {
  setup(PROFILE_MOD);
  await using _screen = await render(serverSlot, { router: false });

  await vi.waitFor(() => expect(mock.panes).toHaveLength(2));
  const profileOf = (url: string) => mock.paneProfiles[mock.panes.indexOf(url)];
  expect(profileOf("https://example.atlassian.net/browse/NC-1")).toBe("profile-igh");
  expect(profileOf("https://example.atlassian.net/browse/NC-2")).toBeUndefined();
});

it("opens a pane link in the browser when the thread has no tab to open it in", async () => {
  setup(OPEN_IN_PANE_MOD);
  await using _screen = await render(slot, { router: false });

  await vi.waitFor(() => expect(mock.opened).toHaveLength(1));
  expect(mock.opened).toEqual(["https://example.atlassian.net/browse/NC-14"]);
  expect(mock.panes).toEqual([]);
});

it("opens a pane link in the browser when the preview browser is unavailable or fails", async () => {
  setup(OPEN_IN_PANE_MOD);
  mock.paneAvailable = false;
  {
    await using _screen = await render(serverSlot, { router: false });
    await vi.waitFor(() => expect(mock.opened).toHaveLength(1));
    expect(mock.panes).toEqual([]);
  }

  setup(OPEN_IN_PANE_MOD);
  mock.paneFails = true;
  await using _screen = await render(serverSlot, { router: false });
  await vi.waitFor(() => expect(mock.opened).toHaveLength(1));
  expect(mock.opened).toEqual(["https://example.atlassian.net/browse/NC-14"]);
});

const DRAFT_MOD = `<body><script>
  parent.postMessage({ type: "t3.draftPrompt", text: "Record PR 2884 in the ledger." }, "*");
  parent.postMessage({ type: "t3.fetch", requestId: "after", url: "https://echo.invalid/after" }, "*");
</script></body>`;

const threadRef = scopeThreadRef("env-1" as never, "thread-1" as never);
const composerPrompt = () => useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt;

it("puts a mod's draft below what is already typed in the composer, without sending it", async () => {
  setup(DRAFT_MOD);
  useComposerDraftStore.getState().setPrompt(threadRef, "Fix the pipeline.");
  await using _screen = await render(serverSlot, { router: false });

  await vi.waitFor(() =>
    expect(composerPrompt()).toBe("Fix the pipeline.\n\nRecord PR 2884 in the ledger."),
  );
});

it("drops a draft when the thread is not on the server yet", async () => {
  setup(DRAFT_MOD);
  useComposerDraftStore.getState().setPrompt(threadRef, "Keep me.");
  await using _screen = await render(slot, { router: false });

  // The mod's fetch comes after its draft and the host answers in order, so the draft has been handled.
  await vi.waitFor(() => expect(mock.fetched).toHaveLength(1));
  expect(composerPrompt()).toBe("Keep me.");
});
