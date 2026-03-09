# E2E Workflow Test Results
Date: 2026-03-09
Environment: https://eshaansood.org

## Summary
3 flows passed, 15 failed, and 2 were blocked.

The live app can authenticate through the Hub sign-in screen into Keycloak, load the Hub, create a project, and open the project Overview/Work surfaces. Most of the requested end-to-end workflow is not currently shippable in production: project task/event creation from Overview is missing, the pane `Tasks` module does not exist, calendar creation paths dead-end, the bottom-toolbar quick add is non-functional for reminders/events, global search is disabled, the live notifications websocket returns errors, and the collaborative document websocket fails authentication so document sync/persistence is unreliable.

## Flow Results

### Flow 1 — Authentication
Status: FAIL
Notes: Navigating to `https://eshaansood.org` loaded the app's own sign-in page first instead of immediately redirecting to Keycloak. Clicking `Continue with Keycloak` did open `https://auth.eshaansood.org`, login with User A succeeded, and the app returned to `/projects` with the bottom toolbar present. The flow still fails because the initial redirect behavior did not match the expected flow and browser console errors were present on load from the hub live websocket.

### Flow 2 — Hub layer: personal dashboard
Status: FAIL
Notes: The Hub loaded and the `Daily Brief`, `Project Lens`, and `Stream` tabs all rendered. `Daily Brief` showed empty-state copy, `Project Lens` loaded project cards with `0 items`, and `Stream` loaded with an empty-state view. The Hub heading clearly identified the page as `Hub`, but there was no hub-embedded notifications section on the dashboard itself, only the global notification bell panel, so this did not fully satisfy the requested notification check.

### Flow 3 — Hub layer: personal task creation
Status: PASS
Notes: Using the Hub `New Capture` modal with destination `Tasks`, I created `Hub Personal Task E2E`. It appeared in the Hub `Stream` view as an `Inbox & Unassigned` task. When I checked `E2E Test Project` Overview Tasks, that personal task did not appear there.

### Flow 4 — Hub layer: personal calendar
Status: FAIL
Notes: I could not find a true personal Hub calendar surface. Using the Hub `New Capture` modal with destination `Calendar` redirected into the last-opened project Work route with `?capture=1&intent=event` and immediately failed with `No collection available for quick capture in this project.` The requested personal calendar event was not created.

### Flow 5 — Create a project
Status: PASS
Notes: I created `E2E Test Project` from the Hub `Create Project` form. The app navigated directly into the new project's Overview route and the project then appeared in the Hub projects list.

### Flow 6 — Project Overview tab
Status: PASS
Notes: Opening `E2E Test Project` loaded the Overview tab with the project name in the header. The collaborator list showed at least User A. The `Timeline`, `Calendar`, and `Tasks` sub-views were present. `Timeline` loaded and included a `project.created` entry. `Calendar` and `Tasks` both rendered without crashing.

### Flow 7 — Project task creation and aggregation
Status: FAIL
Notes: The Overview `Tasks` view is currently read-only. There was no create-task control there; the empty state explicitly says `No structured tasks yet. Create a task record from Work or quick capture.` Because the required Overview-based task creation UI does not exist, I could not create `Project Overview Task E2E` or validate timeline/hub aggregation from this flow.

### Flow 8 — Project calendar event and aggregation
Status: FAIL
Notes: The Overview `Calendar` view is also read-only. It rendered `No relevant events yet` with empty-state copy, but there was no event creation control. I could not create `Project Calendar Event E2E` or validate calendar/timeline/hub aggregation from this flow.

### Flow 9 — Work tab and pane creation
Status: FAIL
Notes: The project already had one pane, `Main Work`, so pane creation was not required. Opening it loaded both a modules area and a document area. The flow still fails because console errors were present on pane load, including repeated hub live websocket `503` failures and later collab websocket errors once the workspace document initialized.

### Flow 10 — Pane modules: add a Tasks module
Status: FAIL
Notes: There is no `Tasks` module option in the live pane module picker. The available module buttons were `Table`, `Kanban`, `Calendar`, `Timeline`, `Files`, and `Quick Thoughts`. Because the required module does not exist, the rest of this flow could not be performed.

### Flow 11 — Pane modules: add a Calendar module
Status: FAIL
Notes: I successfully added a `Calendar` module and it appeared in the pane modules area. The module is display-only in this build: it showed an empty-state message and scope/view toggles, but no event creation UI. I could not create `Pane Calendar Event E2E`, so aggregation checks could not be completed.

### Flow 12 — Pane document area: basic editing
Status: FAIL
Notes: I clicked into the document area and typed `E2E document content test`; the text appeared immediately in the current session. After navigating away to Overview and back to Work, the text was gone. This did not persist across navigation.

### Flow 13 — Pane document area: Yjs real-time collaboration (concurrent)
Status: FAIL
Notes: I opened two simultaneous browser contexts for User A and User B on the same pane document. User A typed `Hello from User A` and User B did not see it within 5 seconds without refresh. User B typed `Hello from User B` and User A did not see it within 5 seconds without refresh. Each browser only showed its own local text. Console errors showed the collab websocket failing with `HTTP Authentication failed; no valid credentials available`, so real-time collaboration was not functioning.

### Flow 14 — Invite collaborator and permission check
Status: FAIL
Notes: Before being added, User B could not see `E2E Test Project`. As User A, entering User B's email in `Collaborator email` and clicking `Add collaborator` added User B directly to the collaborator list immediately. There was no pending invite state and no approval step. After reload, User B could see the project right away. User B defaulted to read-only pane access, which matched the expected permission behavior, but the invite/approval workflow and notification expectation were missing.

### Flow 15 — Pane editor elevation
Status: FAIL
Notes: Toggling User B into the pane membership list changed User B's Work view from read-only to the editable pane UI, so elevation does appear to work. The flow still fails because User A was not silent: the owner still appeared in the pane editor list as a disabled checkbox. Also, even after elevation, collaborative syncing was still broken because the collab websocket auth failed.

### Flow 16 — Notification bell
Status: BLOCKED
Notes: The notification bell opened and closed a panel successfully, and the empty state `You're all caught up.` was shown. The collaboration/member-add flows did not produce visible notifications, so I could not validate notification item presence, navigation-on-click, or the disabled `Add to reminders` button on a real notification row.

### Flow 17 — Toolbar quick add
Status: FAIL
Notes: Clicking the bottom-toolbar quick add button opened a capture textarea as expected. Submitting `E2E quick capture test` as the default reminder capture redirected into the project Work route and failed with `No collection available for quick capture in this project.` This path is currently non-functional for the requested end-to-end create behavior.

### Flow 18 — Global search
Status: FAIL
Notes: The bottom-toolbar search control is present but disabled. Its title indicates `Global search is not wired yet.` No search workflow could be run.

### Flow 19 — Hub aggregation final check
Status: BLOCKED
Notes: Full aggregation validation was blocked because earlier flows never successfully created the required project task, pane task, project calendar event, or pane calendar event. I could partially confirm that the personal task created in Flow 3 surfaced in Hub `Stream`, but `Daily Brief` remained empty and `Project Lens` still showed `0 items` for `E2E Test Project`.

### Flow 20 — Cleanup
Status: FAIL
Notes: I could not find a project delete control in the Hub projects list or project UI. I attempted direct cleanup against `DELETE /api/hub/projects/:projectId` to avoid leaving test data behind, but the live API returned `404`, and User B still saw `E2E Test Project` afterward. The Hub personal calendar event was never created, so there was nothing to delete there. I also did not find a working personal task deletion path for `Hub Personal Task E2E`.

## Yjs Collaboration Latency
User A -> User B: no update observed within 5 seconds; effective latency was greater than 5000 ms / no sync.

User B -> User A: no update observed within 5 seconds; effective latency was greater than 5000 ms / no sync.

## Console Errors
- Flow 1: `WebSocket connection to 'wss://api.eshaansood.org/api/hub/live?...' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID`
- Flows 1, 9, 12, 13, 16, 17: `WebSocket connection to 'wss://api.eshaansood.org/api/hub/live?...' failed: Error during WebSocket handshake: Unexpected response code: 503`
- Flows 9, 13: `WebSocket connection to 'wss://collab.eshaansood.org/...doc_id=...' failed: HTTP Authentication failed; no valid credentials available`
- Flows 9, 13: `Failed to load resource: the server responded with a status of 404 ()`

## Broken or Non-Functional Features
- Root auth flow does not immediately redirect to Keycloak; it stops on an app sign-in screen first.
- Hub live notifications websocket is failing, first with certificate trust errors in a raw browser run and then with `503` handshake failures in the main workflow run.
- The Hub dashboard does not expose a notifications section on the page itself.
- Hub personal calendar creation is not available; Hub `Calendar` capture misroutes into a project work capture and fails.
- Project Overview has no task creation UI.
- Project Overview has no calendar event creation UI.
- Pane module picker has no `Tasks` module.
- Pane `Calendar` module is read-only and cannot create events.
- Workspace document text did not persist after navigation.
- Collaborative document sync is broken; the collab websocket fails authentication and cross-user updates never arrive.
- Collaborator management is direct-add only; there is no pending invite or approval workflow in the tested UI.
- Owner access is not silent in pane editor management; the owner still appears in the editor list.
- Notification flows did not surface actual notification items from collaboration/member events.
- Bottom-toolbar quick add opens but reminder/event capture fails with `No collection available for quick capture in this project.`
- Global search is present but disabled.
- Project deletion is not available in the UI, and direct live API cleanup returned `404`.

## Aggregation Gaps
- `Hub Personal Task E2E` appeared in Hub `Stream`, but I did not see it surfaced in `Daily Brief`.
- `Project Lens` still showed `0 items` for `E2E Test Project` after workflow activity.
- `Project Overview Task E2E` was never created because the required Overview creation UI does not exist.
- `Pane Task E2E` could not be created because there is no pane `Tasks` module.
- `Hub Calendar Event E2E`, `Project Calendar Event E2E`, and `Pane Calendar Event E2E` were not created because the tested calendar creation paths were unavailable or failed.
- Collaboration/member-add actions did not generate visible notifications in the notification panel.

## Observations
- The project shell prominently renders `PROJECT SPACE` and behaves more like a workbench than a finished production workspace flow.
- The newly created project came with a default pane named `Main Work`; I did not need to create an initial pane.
- The Work timeline recorded `project.created`, `pane.updated`, and `doc.snapshot saved` entries, so some timeline plumbing is live even while the richer workflow paths are incomplete.
- For User B before pane elevation, the Work screen showed a slightly contradictory state: `Other panes (1)` / `No panes available` while still rendering the pane shell in read-only mode.
- The toolbar notification panel itself is implemented cleanly enough to open/close and filter, but because the live notification feed is unhealthy, most meaningful notification behavior could not be exercised.
