# Default browser profile per project (fork patch)

Branch `feat/project-browser-profile` in `cveld/t3code`. Fork-only note: it describes a local patch carried on top of
upstream `pingdotgg/t3code` and is not part of any upstream pull request. Written 2026-12-04 on top of `v0.1.13`
(`bc0f04da94`).

## Why

A new browser tab that names no profile opens in one global default (`browserDefaultProfileId`, "Set as default" under
Settings → Integrations → Browser profiles). With separate profiles per customer (here: `Novulo` and `IGH`), the default
has to follow the project: a thread in the Novulo project opens `Novulo`, a thread in the IGH project opens `IGH`.

## What it does

- Settings → Projects → pick a project → **Browser profile**: "Use global default" or any non-incognito profile.
- A new tab opens in this order: explicit profile (for example the Browser button's profile menu), then the project's
  choice, then the global default.
- Applies to the paths that open a tab from the client: the Browser button, links in chat, file previews, and links from
  the terminal (`openPreviewSession`, `openUrlInPreview`/`openFileInPreview`, `openTerminalLinkInPreview`).
- A choice that points at a deleted or incognito profile falls back to the global default, like the global setting itself.
- The profile badge in the preview toolbar now compares a tab against the project's default instead of the global one.

## Design

- New client setting `browserProjectProfiles: Record<projectKey, BrowserProfileId>` (default `{}`) in
  `packages/contracts/src/settings.ts`, also in `ClientSettingsPatch`. Client-local on purpose: a Chromium partition only
  exists on the device that owns the profile.
- The project key is the **logical project group key** of the sidebar, the same key the browser history uses
  (`resolveThreadProjectKey` / `useThreadHistoryProjectKey` in `browserHistoryStore.ts`, now exported). A project row that
  groups several checkouts therefore shares one choice, and the settings page uses `group.projectKey`, so the setting and
  the lookup cannot drift apart.
- `browser/browserDefaults.ts`: `BrowserDefaults.projectProfiles` and the pure `browserProfileIdForProject(defaults, key)`.
- `browser/threadBrowserProfile.ts` (new): `resolveThreadBrowserProfileId` (for open paths, after settings hydration) and
  `useThreadBrowserProfileId` (reactive, for the badge).
- `ProjectSettingsPanel.tsx`: `ProjectBrowserProfileSelect`, a client setting like the checkout grouping rule, so it needs no
  write access to the project.

## Upstream check (2026-12-04)

Searched `pingdotgg/t3code` issues, pull requests and discussions for "browser profile" with project, workspace and
default.

| Item                                                                                                                                                          | State                                                                                                                                                                               | Relevance                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Discussion [#18004](https://github.com/pingdotgg/t3code/discussions/18004) "Per-project default browser profile (so agent-opened tabs use the right profile)" | open, 6 comments, maintainer triage 2026-09-23                                                                                                                                      | The request this patch implements. Triage: feature request, not a bug; keep as tracker; client-local per-project profile that defaults to the global one. Comments ask for link clicks to follow it too, a pattern rule per repository owner, and a right-click entry in the sidebar |
| Discussion #13255                                                                                                                                             | closed as duplicate of #18004                                                                                                                                                       | Same write-up                                                                                                                                                                                                                                                                        |
| Pull request [#29320](https://github.com/pingdotgg/t3code/pull/29320) "feat(web): projects can choose their default browser profile" (author svetch)          | **open**, `CONFLICTING`, labels `needs-rebase`, `size:L`, `vouch:unvouched`; the bot warned on 2026-11-16, 11-27 and 12-03 that it closes after 7 days of conflict with no activity | The same feature, upstream shape. See the comparison below                                                                                                                                                                                                                           |
| Pull requests #9704 (agent `profileId` on `preview_open`), #9402, #8256                                                                                       | all closed, not merged                                                                                                                                                              | Named in the triage as related. Not available upstream                                                                                                                                                                                                                               |
| Discussion [#31160](https://github.com/pingdotgg/t3code/discussions/31160) "Open a thread's links in the browser profile assigned to its provider instance"   | open, no comments                                                                                                                                                                   | Different axis (provider instance, not project)                                                                                                                                                                                                                                      |
| Discussions #31431, #33011                                                                                                                                    | open                                                                                                                                                                                | Agent-opened previews and profile isolation, not a project default                                                                                                                                                                                                                   |

No upstream issue exists for this besides discussion #18004; no pull request is linked to it by a closing reference.

### Comparison with #29320

#29320 is the broader implementation. It is based on `main` of about 2026-11-02 and conflicts with `v0.1.13`.

|                                                               | #29320                                                                                                                                | This patch                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Setting                                                       | `browserProjectProfileIds`, key `repository:<grouping key>` or `checkout:<env>:<path>`                                                | `browserProjectProfiles`, key = sidebar group key |
| Hand-opened tabs (button, links, terminal, file)              | yes                                                                                                                                   | yes                                               |
| Preview badge relative to project default                     | yes                                                                                                                                   | yes                                               |
| Agent-opened tabs (`preview_open` through the server browser) | yes: `PreviewReportProfilesInput.projectProfileIds`, `ServerBrowser` resolves the thread's project, `preview_status.defaultProfileId` | **no**, still the global default                  |
| Settings UI                                                   | row in Settings → Browser after choosing a project, with a "Mixed" state                                                              | row in Settings → Projects                        |
| Removing a profile drops project choices                      | yes                                                                                                                                   | no; the choice is ignored and falls back          |
| Docs                                                          | `docs/user/project-settings.md`                                                                                                       | this file                                         |

## Drop condition

Drop this branch when upstream ships a per-project default browser profile (#29320 or an equivalent). If #29320 is
rebased and merged, prefer it: it also covers agent-opened tabs. Migrate any stored `browserProjectProfiles` choices by
hand, because the key format differs. If we adopt #29320 first instead, cherry-pick it with its original author, as for
other upstream pull requests, and drop this branch.

## Known limits

- Agent-opened tabs (server browser) ignore the project choice. This patch changes the client only.
- An already open tab keeps the profile it was created with. Only new tabs follow the project.
- Legacy tabs without a stored profile id still latch the global default in `useTabProfileId`.
- New texts are English in every locale catalog (`i18n:generate` rewrote all catalogs wholesale on this base, so only the
  five new keys were added by hand).

## Verification (2026-12-04)

- Typecheck without errors: contracts, web, desktop, mobile, server. `i18n:check`, format, lint and knip (commit hook) pass.
- Unit: `browserDefaults.test.ts` (resolver), `openPreviewSession.test.ts` (project choice for session and link, fallback,
  explicit profile wins), `openTerminalLinkInPreview.test.ts`.
- Browser (Chromium): `ProjectSettingsPanel.browser.test.tsx` (save, show, reset), `PreviewView.browser.test.tsx`.
- `DesktopClientSettings.test.ts` has one failing symlink test that also fails without this patch on Windows.
- Not verified: the live app, the full test suite, `check:changed`.
