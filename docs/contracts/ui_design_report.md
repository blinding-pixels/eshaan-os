# UI Design Implementation Report (Contract V1)

## Scope
This report reflects implemented UI wiring after contract-first rewrites in:
- `src/App.tsx`
- `src/pages/ProjectsPage.tsx`
- `src/pages/ProjectSpacePage.tsx`
- `src/features/notes/CollaborativeLexicalEditor.tsx` (reused)

## Shadcn/Radix Primitive Inventory (used)
- `Dialog` (`src/components/ui/dialog.tsx`)
  - Used for Record Inspector quick-dismissible surface.
  - Behavior: Esc close, overlay close, focus restore handled by Radix dialog semantics.
- Existing Radix-backed primitives retained in repo but not central to this vertical-slice pass.

## Bespoke Hub OS Components (implemented)
### Project Space Shell
- Location: `src/pages/ProjectSpacePage.tsx`
- Responsibility:
  - project-level nav with exactly Overview/Work/Tools
  - pinned pane tabs routing to same Work pane route
  - pane-switcher hide behavior when opened from pinned route

### Overview Header
- Location: `src/pages/ProjectSpacePage.tsx` (Overview section)
- Responsibility:
  - project identity
  - collaborator chips from `project_members`
  - collaborator add action

### Pane Manager
- Location: `src/pages/ProjectSpacePage.tsx` (Work section)
- Responsibility:
  - create/rename/reorder/delete panes
  - toggle pin state
  - pane membership controls (subset of project collaborators)

### Workspace Doc Surface
- Location: `src/pages/ProjectSpacePage.tsx` + `src/features/notes/CollaborativeLexicalEditor.tsx`
- Responsibility:
  - one doc per pane
  - collab room keyed by `doc_id`
  - presence heartbeat posting to docs presence endpoint

### Doc Node-Anchored Comment Panel
- Location: `src/pages/ProjectSpacePage.tsx`
- Responsibility:
  - create/list/resolve/reopen comments anchored to Lexical node keys
  - surface orphaned comments when the anchored node no longer exists

### Table Module Wrapper
- Location: `src/pages/ProjectSpacePage.tsx`
- Responsibility:
  - query `views/query` for table view
  - create task records
  - open inspector from row

### Kanban Module Wrapper
- Location: `src/pages/ProjectSpacePage.tsx`
- Responsibility:
  - group by select field from view config
  - move card by updating record value
  - open inspector from card

### Calendar Module
- Location: `src/pages/ProjectSpacePage.tsx`
- Responsibility:
  - Relevant vs All toggle
  - create event with participants prefilled from active pane members
  - open inspector from event row

### Timeline Feed
- Location: `src/pages/ProjectSpacePage.tsx`
- Responsibility:
  - project timeline render
  - record-link open behavior from timeline items

### Notifications Center
- Location: `src/pages/ProjectSpacePage.tsx` (Tools)
- Responsibility:
  - list notifications
  - mark-read
  - open related record from notification

### Files Attachments UI
- Location: Record Inspector in `src/pages/ProjectSpacePage.tsx`
- Responsibility:
  - upload file
  - attach to record
  - show attachments in inspector

### Asset Library Root Wrapper
- Location: `src/pages/ProjectSpacePage.tsx` (Tools)
- Responsibility:
  - create/list project asset roots
  - list rooted assets through backend proxy endpoint

### Automation Builder Scaffold
- Location: `src/pages/ProjectSpacePage.tsx` (Tools)
- Responsibility:
  - create placeholder automation rule
  - list rules/runs

## Table/Grid Library Decision
- Decision status: no external grid library selected in this pass.
- Implemented approach: native semantic table for contract-correct data wiring.
- Reason: minimal vertical-slice correctness prioritized over advanced grid ergonomics.

## Lexical Customization Surfaces (current)
- Implemented:
  - collaborative Lexical doc per pane with Yjs/WebSocket provider.
- Deferred/customization gaps:
  - typed embed node suite (TaskRef/EventRef/FileRef)
  - inline mention nodes in Lexical doc
  - inline comment anchor visualization in editor
  - backlink visualizations

## Record Inspector UX Decision
- Decision: left slide-in dialog (Radix dialog with full-height left-anchored content panel).
- Trigger sources wired:
  - table row
  - kanban card
  - calendar event row
  - timeline item
  - notification item
- Dismiss behavior:
  - Esc closes
  - explicit close control
  - overlay interaction close
  - focus restoration via Radix dialog behavior
- States rendered:
  - loading
  - error
  - save-in-progress (field value updates)
  - upload-in-progress (attachments)

## Accessibility Baseline (implemented)
- Keyboard reachable controls for nav, pane controls, module actions, inspector actions.
- Dialog semantics via Radix (`role=dialog`, focus trapping, escape-close support).
- Form inputs have visible labels or `aria-label`.
- Tablist semantics applied to Overview and Project-space nav button groups.

## Remaining UI Gaps vs Full Contract
- Focus Mode toolbar/dialog system (section 5 of UI contract) is not yet implemented.
- 12-column layout engine with strict S/M/L placement constraints is simplified in current implementation.
- Mentions autocomplete exists for record comments only; rich doc mention surfaces remain pending.
- Designer handoff v2 was already produced previously and is not regenerated in this execution pass.
