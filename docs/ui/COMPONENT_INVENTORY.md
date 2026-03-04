# Component Inventory - Project Space Wireframe

This inventory covers the wireframe implementation for Project Space v1 contract routes and UI shells.

## Token Reference
- Color tokens: `surface`, `elevated`, `text`, `primary`, `accent`, `on-primary`, `muted`, `subtle`, `warning-subtle`, `danger`, `danger-subtle`, `border-subtle`, `overlay`
- Radius tokens: `panel`, `control`
- Shadow tokens: `soft`, `wireframe`
- Typography tokens: `font-sans`, `font-serif`, `font-logo`, `heading-1..4`
- Spacing tokens: `2xs`, `xs`, `sm`, `md`, `lg`, `xl`

## Navigation and Shell Components

| Component | Purpose | Props / Inputs | Variants | States | Accessibility Notes | Token Dependencies | Library Fit |
|---|---|---|---|---|---|---|---|
| `TopNavTabs` | Project-level navigation shell with exactly Overview / Work / Tools tabs | `activeTab`, `onNavigateTab`, `pinnedPanes`, `activePaneId`, `openedFromPinnedTab` | Top-level tab row + pinned shortcuts row | default, hover, focus-visible, selected | `role=tablist`, `role=tab`, arrow-key cycling (left/right/home/end), `aria-selected`, `aria-controls` | `bg-elevated`, `bg-surface`, `bg-accent`, `text-primary`, `text-on-primary`, `border-subtle` | Good Radix Tabs candidate for top tabs; pinned shortcut row bespoke |
| `PinnedPaneShortcutButton` | Quick open pinned pane in top nav | `paneId`, `title`, `onOpen`, `selected` | selected, unselected | default, hover, focus, selected | `aria-label` includes pane title | `bg-surface`, `bg-accent`, `text-primary`, `text-on-primary`, `border-subtle` | Bespoke (shortcut behavior + query intent) |
| `PinnedPaneUnpinButton` | Remove pinned pane shortcut | `paneId`, `onUnpin` | compact text button | default, hover, focus | Screen-reader label per pane | `border-subtle`, `text-muted`, `bg-surface` | Bespoke |

## Overview Components

| Component | Purpose | Props / Inputs | Variants | States | Accessibility Notes | Token Dependencies | Library Fit |
|---|---|---|---|---|---|---|---|
| `ProjectHeader` | Overview-only project identity and membership block | `projectName`, `projectSummary`, `collaborators`, `clients` | with/without clients, dense/expanded list | default | Semantic headings and grouped lists (`ul/li`) | `bg-elevated`, `bg-surface`, `text-primary`, `text-text`, `text-muted`, `border-subtle` | Bespoke |
| `CollaboratorChip` | Shows collaborator and role | `name`, `role` | role tone (owner/editor/viewer) | default, focusable if interactive in future | Currently static text chip | `bg-surface`, `border-subtle`, `text-text` | Could map to library Badge |
| `ClientReferenceRow` | Shows client reference for automations | `name`, `contact` | compact row | default | Static content | `bg-surface`, `text-primary`, `text-muted`, `border-subtle` | Bespoke |
| `SubViewSwitcher` | Switches Overview sub-views (Timeline/Calendar/Tasks only) | `activeView`, `onSelectView` | 3 fixed tabs | default, hover, focus-visible, selected | `role=tablist`, `role=tab`, arrow-key cycling, `aria-selected`, `aria-controls` | `bg-surface`, `bg-accent`, `text-primary`, `text-on-primary`, `border-subtle` | Good Radix Tabs candidate |
| `TimelineShell` | Project-wide timeline placeholder | timeline item list | empty/non-empty | default, empty | Semantic list | `bg-surface`, `text-text`, `text-primary`, `text-muted`, `border-subtle` | Bespoke |
| `TimelineItemRow` | Individual timeline event row | `date`, `actor`, `text` | with/without object link | default, hover (future) | Keep readable date + actor text order | `bg-surface`, `text-primary`, `text-text`, `text-muted`, `border-subtle` | Could map to list item primitive |
| `CalendarShell` | Project calendar placeholder shell | date cells, weekday labels | monthly grid shell | default, empty | Landmarks + descriptive heading text | `bg-surface`, `text-muted`, `border-subtle` | Bespoke |
| `CalendarGrid` | Grid container for day cells | `days[]` | 7-column grid | default | Must stay readable on mobile (wrap/scroll as needed) | `border-subtle`, `bg-surface` | Bespoke |
| `DayCell` | Placeholder day tile | `dayIndex`, optional events | empty/with event chips | default | Semantic text and clear event labels | `bg-surface`, `text-muted`, `border-subtle` | Could map to Card |
| `EventChip` | Event placeholder within day cell | `label` | info/warning (future) | default | Keep short readable label | `bg-warning-subtle`, `text-text`, `border-subtle` | Badge/Chip library candidate |
| `TaskShell` | Project tasks placeholder shell | task rows | empty/non-empty | default, empty | Group heading + list semantics | `bg-surface`, `text-muted`, `border-subtle` | Bespoke |
| `TaskRow` | Task item placeholder | `title`, `assignee`, `status` | status variants (todo/in-progress/done) | default, selected (future) | readable label before status pill | `bg-surface`, `text-text`, `text-muted`, `border-subtle` | Could map to Table row |
| `StatusPill` | Task status visual marker | `status` | todo/in-progress/done | default | Ensure text equivalent | `bg-elevated`, `text-primary`, `border-subtle` | Badge library candidate |

## Work Components

| Component | Purpose | Props / Inputs | Variants | States | Accessibility Notes | Token Dependencies | Library Fit |
|---|---|---|---|---|---|---|---|
| `WorkView` | Work route shell for selected pane | `panes`, `activePaneId`, `collaborators`, callbacks | normal, pinned-entry mode | loading, missing-pane, default | `role=tabpanel`; action buttons are keyboard-operable | `bg-elevated`, `text-primary`, `text-muted`, `border-subtle` | Bespoke |
| `PaneSwitcher` | Route-level pane selector list | `panes`, `activePaneId`, `onSelectPane` | visible / hidden-by-default (pinned entry) | default, hidden, empty | When hidden from pinned entry, reveal button provided; active pane has `aria-current` | `bg-elevated`, `bg-surface`, `text-primary`, `text-muted`, `border-subtle` | Could partially map to Tabs/Listbox |
| `PaneSwitcherRevealButton` | Explicitly reveal hidden switcher | `onReveal` | inline action | default, focus | Clear explain text for hidden state | `bg-surface`, `text-primary`, `border-subtle` | Bespoke |
| `PaneListRow` | Single pane entry in switcher | `title`, `selected`, reorder handlers | selected/unselected | default, selected, disabled reorder buttons | Reorder controls have explicit labels | `bg-surface`, `bg-accent`, `text-primary`, `text-on-primary`, `border-subtle` | Bespoke |
| `PaneHeaderControls` | Pane metadata controls | `title`, `audience`, `members`, pin state | inline editor + audience selector + members | default, disabled (future), validation (future) | Labels bound to inputs/select; grouped via fieldset where needed | `bg-elevated`, `bg-surface`, `text-text`, `text-muted`, `text-primary`, `border-subtle` | Bespoke |
| `PaneRenameInput` | Rename pane | `value`, `onChange`, `onSave` | inline text control | default, focus, invalid (future) | `<label for>` wiring | `bg-surface`, `text-text`, `border-subtle` | Standard input component |
| `PaneAudienceSelector` | Selects `project`, `personal`, `custom-subset` | `value`, `onChange` | three contract-fixed modes | default, focus, disabled (future) | Native select with explicit label | `bg-surface`, `text-text`, `border-subtle` | Standard select component |
| `PaneAudiencePill` | Readable mode badge text | `audienceMode` | project/personal/custom-subset | default | Non-interactive text indicator | `text-muted`, `text-primary` | Badge candidate |
| `CustomSubsetChecklist` | Select subset members for custom audience | `collaborators`, `selectedIds`, `onToggle` | checklist | default, empty | `fieldset` + `legend`; checkbox labels | `bg-surface`, `text-text`, `text-muted`, `border-subtle` | Could map to checkbox group primitive |
| `PaneTabPinButton` | Pin/unpin active pane | `isPinned`, `onToggle` | pin/unpin labels | default, hover, focus, active | `aria-pressed` indicates state | `bg-surface`, `bg-accent`, `text-primary`, `text-on-primary`, `border-subtle` | Toggle button primitive |
| `FocusModeToggleButton` | Enables/disables focus mode | `focusMode`, `onToggle` | enter/exit labels | default, active | `aria-pressed` for toggle state | `bg-surface`, `bg-accent`, `text-primary`, `text-on-primary`, `border-subtle` | Toggle button primitive |
| `OrganizationAreaShell` | Top pane region for module layout | `modulesEnabled`, `modules`, add handlers | enabled/disabled | default, empty, full (max 6) | Region heading and explanatory text | `bg-elevated`, `bg-surface`, `text-primary`, `text-muted`, `border-subtle` | Bespoke |
| `ModuleGrid` | 12-column module layout container | `modules` | responsive 12-col grid | default, empty | Structural list semantics | `border-subtle` | Bespoke layout primitive |
| `ModuleCard` | Module instance tile | `label`, `size`, `lens`, remove action | size tiers `S/M/L`, lens `project/pane_scratch` | default, focus, removable | Remove action has explicit `aria-label` | `bg-surface`, `text-primary`, `text-muted`, `border-subtle` | Card + badge primitives |
| `AddModuleButton` | Opens module picker dialog | `onOpen`, `disabled` | enabled/disabled | default, disabled | Clear disabled state when max reached | `bg-surface`, `text-primary`, `border-subtle` | Standard button |
| `ModulePickerDialog` | Adds module instance to pane | `open`, `templates`, `onAdd`, `onClose` | template list | default, focus-trapped, closing | Uses `role=dialog`, `aria-modal`; Esc closes via `AccessibleDialog` | `bg-elevated`, `bg-surface`, `text-primary`, `text-muted`, `border-subtle`, `overlay` | Strong Radix Dialog candidate |
| `ModulePickerRow` | Module template line item in picker | `template`, add action | per module type | default, disabled add | Add action has clear label | `bg-surface`, `text-primary`, `text-muted`, `border-subtle` | List row primitive |
| `FocusModeToolbar` | Collapsed module icon tools | `modules`, `onOpenModule` | up to 6 icons | default, empty | Buttons include full `aria-label` despite compact icon text | `bg-elevated`, `bg-surface`, `text-primary`, `border-subtle` | Bespoke |
| `FocusModeModuleIconButton` | Iconized module action in toolbar | `module`, `onOpen` | module-specific initials | default, hover, focus | `aria-label` must announce module name | `bg-surface`, `text-primary`, `border-subtle` | Could map to IconButton |
| `ModuleDialog` | Focus-mode module overlay | `open`, `module`, `onClose` | per module type | default, focus-trapped, closing | Dialog semantics and Esc close behavior | `bg-elevated`, `bg-surface`, `text-primary`, `text-muted`, `border-subtle`, `overlay` | Strong Radix Dialog candidate |
| `WorkspaceSurfacePlaceholder` | Bottom pane region placeholder for future Lexical/Yjs | `workspaceEnabled`, `docBindingMode` | enabled/disabled region | default, disabled region | Marked as placeholder; retains clear boundary text | `bg-elevated`, `bg-surface`, `text-text`, `text-muted`, `border-subtle` | Bespoke |

## Tools Components

| Component | Purpose | Props / Inputs | Variants | States | Accessibility Notes | Token Dependencies | Library Fit |
|---|---|---|---|---|---|---|---|
| `ToolsSectionShell` | Wraps each tools section | `title`, `description`, children | Live Tools / Automation Builder | default | Section heading hierarchy | `bg-elevated`, `text-primary`, `text-muted`, `border-subtle` | Bespoke section wrapper |
| `LiveToolRow` | Live tool invocation row | `name`, `status`, run action | status variants | default, running (future), disabled (future), error (future) | Run button keyboard operable | `bg-surface`, `text-primary`, `text-muted`, `border-subtle` | Could map to Data row |
| `AutomationBuilderShell` | Placeholder shell for builder flow | placeholder slots | empty/with draft | default | Clear placeholder guidance for next implementation | `bg-surface`, `text-text`, `text-muted`, `border-subtle` | Bespoke |
| `PrimaryActionButton` | Base action button style used in wireframe | button text + handler | primary/neutral/danger (future) | default, hover, focus, disabled, active | Buttons must have explicit labels | `bg-accent`, `text-on-primary`, `border-subtle` | Library button primitive |
| `SecondaryActionButton` | Neutral wireframe button | text + handler | compact/regular | default, hover, focus, disabled | Keep contrast with background | `bg-surface`, `text-primary`, `border-subtle` | Library button primitive |

## Shared Utility Components

| Component | Purpose | Props / Inputs | Variants | States | Accessibility Notes | Token Dependencies | Library Fit |
|---|---|---|---|---|---|---|---|
| `AccessibleDialog` (existing) | Reusable accessible dialog primitive | `open`, `title`, `description`, `onClose`, `triggerRef` | standard / hidden-header | open, close, focus trap active | Escape closes, focus trap and trigger focus restoration | `bg-elevated`, `border-subtle`, `overlay`, `text-primary`, `text-muted` | Strong Radix Dialog replacement candidate |
| `HeadingUtility` (`heading-1..4`) | Semantic heading typography utilities | heading level class | 1-4 | default | Preserve heading order per route | typography tokens | Keep bespoke utility classes |
| `TokenAliasClasses` | Semantic wireframe classes (`bg-elevated`, `border-subtle`, `bg-accent`) | class usage only | n/a | n/a | Supports future palette swaps without component rewrites | token aliases in `tokens.css` | Keep bespoke token layer |

## Notes for Library Sourcing
- Best candidates for library adoption: Tabs, Dialog, ToggleButton, Badge/Chip, Input, Select, Checkbox group.
- Keep bespoke: pane model UI, pinned-pane shortcuts, focus-mode toolbar behavior, module grid sizing logic, route-aware pane switcher visibility behavior.
