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
