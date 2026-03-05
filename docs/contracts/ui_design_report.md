# UI Design Implementation Report (Contract V1)

## Scope
This report documents the UI implementation for the contract-critical features:
1. Node-anchored doc comments.
2. Mentions + backlinks.
3. View embeds in Lexical docs.
4. Record Inspector relation editing.

## New Bespoke Components

### `CommentRail`
- File: `src/components/project-space/CommentRail.tsx`
- Responsibility:
  - Renders doc comment threads by status.
  - Surfaces orphaned comments separately.
  - Exposes keyboard-accessible thread actions (jump/resolve/reopen).

### `CommentComposer`
- File: `src/components/project-space/CommentComposer.tsx`
- Responsibility:
  - Reusable comment body composer.
  - Mention insertion via `MentionPicker`.
  - Used for node-anchored doc comment dialog workflow.

### `MentionPicker`
- File: `src/components/project-space/MentionPicker.tsx`
- Responsibility:
  - Lightweight mention target picker (users + records).
  - Calls mention search endpoint and inserts typed mention tokens.
  - Used in doc surface and comment surfaces.

### `BacklinksPanel`
- File: `src/components/project-space/BacklinksPanel.tsx`
- Responsibility:
  - Record-inspector backlinks view powered by materialized mentions.
  - Keyboard-reachable backlink list with descriptive labels.
  - Opens source docs/panes and supports node-focus routing when available.

### `ViewEmbedBlock`
- File: `src/components/project-space/ViewEmbedBlock.tsx`
- Responsibility:
  - Renders live table/kanban previews inside Lexical docs.
  - Uses contract ViewQuery API.
  - Supports "Open" action and row/card -> record inspector action.

### `RelationsSection`
- File: `src/components/project-space/RelationsSection.tsx`
- Responsibility:
  - Renders outgoing and incoming relation lists in Record Inspector.
  - Hosts the relation add/remove interaction wiring.
  - Surfaces mutation errors inline.

### `RelationPicker`
- File: `src/components/project-space/RelationPicker.tsx`
- Responsibility:
  - Keyboard-first relation creation flow.
  - Supports target record search and relation-field selection (`via_field_id`).
  - Uses record-only relation candidate search endpoint with project membership access.

### `RelationRow`
- File: `src/components/project-space/RelationRow.tsx`
- Responsibility:
  - Accessible relation row rendering with remove action.
  - Shared by outgoing and incoming relation lists.

## Lexical Customization Additions

### `ViewRefNode`
- File: `src/features/notes/nodes/ViewRefNode.tsx`
- Behavior:
  - Custom Lexical node type: `view-ref`.
  - Stable versioned serialization (`version: 1`).
  - Stores `view_id` and `sizing`.
  - Decorates with `ViewEmbedBlock`.

### View embed runtime context
- File: `src/features/notes/viewEmbedContext.tsx`
- Behavior:
  - Provides access token and open handlers to embedded block decorators.

### Editor wiring updates
- File: `src/features/notes/CollaborativeLexicalEditor.tsx`
- Added plugins/wiring:
  - Mention insertion into current selection.
  - ViewRef insertion.
  - Programmatic node focus/scroll.
  - View embed runtime provider.

## Project Space Surface Updates
- File: `src/pages/ProjectSpacePage.tsx`
- Added behavior:
  - "Comment on block" action with dialog-based composer.
  - Doc comment jump-to-node and orphaned section.
  - Mention insertion in doc content.
  - View picker + "Insert view block" action.
  - Record inspector backlinks panel and backlink navigation.
  - Record inspector relations section with:
    - "Links from this record" (outgoing) list
    - "Links to this record" (incoming) list
    - add relation picker
    - remove relation action

## Primitives Used
- `Dialog` (`src/components/ui/dialog.tsx`)
  - Doc comment composer and record inspector.
- `Popover` (`src/components/ui/popover.tsx`)
  - Mention target picker surface.
- Native `select`
  - Relation-field selection in relation picker.
- Native list/input/select/button semantics for minimal, fully-wired a11y baseline.

## A11y Baseline Implemented
- Esc closes dialog-based doc comment composer.
- Focus returns to invoking control after composer close.
- Comment/backlink controls are keyboard reachable with descriptive labels.
- Timestamp display uses localized readable strings.
- Insert-view picker uses labeled select/listbox semantics.
- Relation picker supports keyboard navigation, labeled controls, ESC close, and focus return to "Add relation".

## Remaining UI Gaps (within current scope)
- `src/components/project-space/ViewEmbedBlock.tsx`: embed is preview-only (no inline cell editing in embedded mode by design for v1).

---

## Bespoke Integration Pass (Designer Handoff 2026-03-04)

### Source Spec
- `/Users/eshaansood/eshaan-os/docs/designer-ui design elements.md`

### Bespoke elements integrated
- Project Space chrome:
  - Top rail tab shell now includes `aria-current="page"` on active items and pinned-pane tabs rendered between Work and Tools with a pin indicator dot.
  - Work-pane switcher now uses `PaneSwitcher` with toolbar semantics, arrow-key focus, Ctrl+Arrow reordering, and explicit reveal affordance when opened from pinned context.
- Views:
  - Table view shell migrated to `TableModuleSkin` (`@tanstack/react-table` + `@tanstack/react-virtual`) with tokenized header/row/cell states, keyboard row open, and empty/loading shells.
  - Kanban view shell migrated to `KanbanModuleSkin` (`@dnd-kit/core` + `@dnd-kit/sortable`) with drag/drop across columns, per-card move control, and tokenized metadata.
  - Calendar view shell migrated to shared `CalendarModuleSkin` in both Overview and Work surfaces (scope toggle, month/year shells, overflow popover, focus-visible handling, empty/loading states).
- Feedback UI:
  - Bannerized warning/error surfaces in `ProjectSpacePage` with `InlineNotice`.
  - Loading skeletons and empty states introduced via shared `ModuleFeedback` helpers.
  - Toast styling updated in `src/components/ui/sonner.tsx` (error/warning/success/info class tones + text hierarchy).
- Embed polish:
  - `ViewEmbedBlock` refreshed with framed header chrome, loading skeleton, empty state, secondary metadata token use, and focus-visible action links.

### Files changed (UI shells and tokens)
- `src/pages/ProjectSpacePage.tsx`
- `src/components/project-space/PaneSwitcher.tsx`
- `src/components/project-space/ViewEmbedBlock.tsx`
- `src/components/project-space/designTokens.ts`
- `src/components/project-space/TasksTab.tsx`
- `src/components/project-space/TimelineTab.tsx`
- `src/components/project-space/CalendarTab.tsx`
- `src/components/project-space/FilterBarOverlay.tsx`
- `src/components/project-space/ModuleFeedback.tsx` (new)
- `src/components/project-space/TableModuleSkin.tsx` (new)
- `src/components/project-space/KanbanModuleSkin.tsx` (new)
- `src/components/project-space/CalendarModuleSkin.tsx` (new)
- `src/components/ui/sonner.tsx`
- `tokens.css`

### Token additions/updates
- Added:
  - `--color-text-secondary` (dark + light mode values)
  - `--color-capture-rail`
  - `--color-capture-rail-actioned`
- Updated:
  - Priority palette constants in `src/components/project-space/designTokens.ts` to:
    - high: `rgb(220 80 100)`
    - medium: `rgb(245 168 80)`
    - low: `rgb(130 190 160)`
- Added token reference comments for typography weight hierarchy (700/500/400) in `tokens.css`.

### Intentional deviations from spec
- Kanban card metadata now reads only explicit field IDs when present in view config (`priority_field_id`, `assignee_field_id`, `due_date_field_id`); if missing, metadata is omitted instead of inferred from field names.
- Pane-management controls (rename/pin/delete/membership) were preserved in a disclosure block under the switcher to avoid changing existing workflows while still applying the bespoke switcher behavior.
- Calendar week/day remain explicit stubs, matching the spec’s “coming soon” direction without changing event data contracts.

### Post-pass: Dependency + Robustness Audit

#### Dependency audit
- `@tanstack/react-table`
  - Status: used
  - Imported in: `src/components/project-space/TableModuleSkin.tsx`
  - Reachability: mounted from `ProjectSpacePage` on routed work surfaces (`/projects/:projectId/work/:paneId` and `/projects/:projectId/work`)
  - Action: kept
  - Why: required by live table module shell (`useReactTable`, sorting/header rendering)
- `@tanstack/react-virtual`
  - Status: used
  - Imported in: `src/components/project-space/TableModuleSkin.tsx`
  - Reachability: same routed work surfaces via `TableModuleSkin`
  - Action: kept
  - Why: required for virtualized row rendering (`useVirtualizer`)
- `@dnd-kit/core`
  - Status: used
  - Imported in: `src/components/project-space/KanbanModuleSkin.tsx`
  - Reachability: mounted from routed work surfaces via `KanbanModuleSkin`
  - Action: kept
  - Why: required for DnD context/sensors/droppable behavior
- `@dnd-kit/sortable`
  - Status: used
  - Imported in: `src/components/project-space/KanbanModuleSkin.tsx`
  - Reachability: same routed work surfaces via `KanbanModuleSkin`
  - Action: kept
  - Why: required for sortable card behavior and keyboard coordinates

#### Kanban robustness changes
- Removed field-name guessing for metadata; card metadata now reads only explicit configured field IDs.
- Added deterministic fallback when grouping field is missing:
  - renders a single `Ungrouped` column with current records
  - shows guidance message that grouping is not configured
  - disables move/drop behavior (no silent reassignment assumptions)
- No backend/schema/auth/API contract changes were introduced.

#### Build warning findings
- Before post-pass split: single main chunk around `dist/assets/index-*.js` at ~1,068 kB (minified), triggering Vite’s 500 kB warning.
- Post-pass action: lazy-loaded `TableModuleSkin` and `KanbanModuleSkin` at `ProjectSpacePage` seam.
- After split (`npm run build -- --sourcemap`):
  - `dist/assets/TableModuleSkin-*.js` ~68.9 kB
  - `dist/assets/KanbanModuleSkin-*.js` ~50.5 kB
  - main `dist/assets/index-*.js` reduced to ~951.5 kB but still above warning threshold
- Sourcemap attribution:
  - TanStack and dnd-kit packages moved out of the main chunk (present in dedicated lazy chunks only).
  - Remaining large main chunk is primarily existing app/runtime dependencies (notably `react-dom`, `react-router`, `yjs/lib0`, `lexical` families).
- Further chunk reduction is deferred to a separate optimization pass to avoid broad refactors.
