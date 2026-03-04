import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibleDialog } from '../ui/AccessibleDialog';
import { cn } from '../../lib/cn';
import { MAX_MODULES_PER_PANE, getModuleColumnSpan, moduleTemplates } from './mockProjectSpace';
import type { AudienceMode, Collaborator, ModuleTemplate, PaneModule, WorkPane } from './types';

interface WorkViewProps {
  projectId: string;
  panes: WorkPane[];
  activePaneId: string | null;
  collaborators: Collaborator[];
  openedFromPinnedTab: boolean;
  isPinned: boolean;
  onSelectPane: (paneId: string) => void;
  onCreatePane: () => void;
  onMovePane: (paneId: string, direction: 'up' | 'down') => void;
  onRenamePane: (paneId: string, title: string) => void;
  onSetAudienceMode: (paneId: string, mode: AudienceMode) => void;
  onToggleCustomMember: (paneId: string, collaboratorId: string) => void;
  onTogglePin: (paneId: string) => void;
  onAddModule: (paneId: string, template: ModuleTemplate) => void;
  onRemoveModule: (paneId: string, moduleId: string) => void;
}

const audienceOptions: Array<{ id: AudienceMode; label: string }> = [
  { id: 'project', label: 'Project' },
  { id: 'personal', label: 'Personal' },
  { id: 'custom-subset', label: 'Custom Subset' },
];

const audienceLabels: Record<AudienceMode, string> = {
  project: 'Project',
  personal: 'Personal',
  'custom-subset': 'Custom Subset',
};

const moduleIcon = (moduleLabel: string): string =>
  moduleLabel
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

export const WorkView = ({
  projectId,
  panes,
  activePaneId,
  collaborators,
  openedFromPinnedTab,
  isPinned,
  onSelectPane,
  onCreatePane,
  onMovePane,
  onRenamePane,
  onSetAudienceMode,
  onToggleCustomMember,
  onTogglePin,
  onAddModule,
  onRemoveModule,
}: WorkViewProps) => {
  const [paneSwitcherVisible, setPaneSwitcherVisible] = useState(!openedFromPinnedTab);
  const [renameDraft, setRenameDraft] = useState('');
  const [focusMode, setFocusMode] = useState(false);
  const [modulePickerOpen, setModulePickerOpen] = useState(false);
  const [activeModuleDialog, setActiveModuleDialog] = useState<PaneModule | null>(null);

  const addModuleButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusDialogTriggerRef = useRef<HTMLElement | null>(null);

  const activePane = useMemo(
    () => panes.find((pane) => pane.id === activePaneId) ?? null,
    [activePaneId, panes],
  );

  useEffect(() => {
    setPaneSwitcherVisible(!openedFromPinnedTab);
  }, [openedFromPinnedTab, activePaneId]);

  useEffect(() => {
    setRenameDraft(activePane?.title || '');
    setFocusMode(false);
    setModulePickerOpen(false);
    setActiveModuleDialog(null);
  }, [activePane?.id, activePane?.title]);

  const memberLookup = useMemo(
    () => Object.fromEntries(collaborators.map((collaborator) => [collaborator.id, collaborator.name])),
    [collaborators],
  );

  if (panes.length === 0) {
    return (
      <section id="project-panel-work" role="tabpanel" aria-labelledby="project-tab-work" className="space-y-4">
        <div className="rounded-panel border border-subtle bg-elevated p-4">
          <h2 className="heading-2 text-primary">Work</h2>
          <p className="mt-2 text-sm text-muted">No panes configured yet.</p>
          <button
            type="button"
            onClick={onCreatePane}
            className="mt-3 rounded-panel border border-subtle bg-surface px-3 py-2 text-sm font-semibold text-primary"
          >
            Create first pane
          </button>
        </div>
      </section>
    );
  }

  if (!activePane) {
    return (
      <section id="project-panel-work" role="tabpanel" aria-labelledby="project-tab-work" className="space-y-4">
        <div className="rounded-panel border border-danger bg-danger-subtle p-4">
          <h2 className="heading-2 text-danger">Pane not found</h2>
          <p className="mt-2 text-sm text-danger">The requested pane does not exist in this project space.</p>
          <button
            type="button"
            onClick={() => onSelectPane(panes[0].id)}
            className="mt-3 rounded-panel border border-danger bg-surface px-3 py-2 text-sm font-semibold text-danger"
          >
            Open first available pane
          </button>
        </div>
      </section>
    );
  }

  const moduleLimitReached = activePane.modules.length >= MAX_MODULES_PER_PANE;

  const activeMembers =
    activePane.audienceMode === 'project'
      ? collaborators.map((member) => member.name)
      : activePane.audienceMode === 'personal'
        ? [collaborators[0]?.name || 'Current User']
        : activePane.customMemberIds.map((memberId) => memberLookup[memberId]).filter(Boolean);

  return (
    <section id="project-panel-work" role="tabpanel" aria-labelledby="project-tab-work" className="space-y-4">
      <div className="rounded-panel border border-subtle bg-elevated p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="heading-2 text-primary">Work</h2>
            <p className="text-sm text-muted">Route-level pane selection is active at /projects/{projectId}/work/:paneId.</p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setFocusMode((current) => !current)}
              className={cn(
                'rounded-panel border border-subtle px-3 py-2 text-sm font-semibold',
                focusMode ? 'bg-accent text-on-primary' : 'bg-surface text-primary',
              )}
              aria-pressed={focusMode}
            >
              {focusMode ? 'Exit Focus Mode' : 'Enter Focus Mode'}
            </button>

            <button
              type="button"
              onClick={() => onTogglePin(activePane.id)}
              className={cn(
                'rounded-panel border border-subtle px-3 py-2 text-sm font-semibold',
                isPinned ? 'bg-accent text-on-primary' : 'bg-surface text-primary',
              )}
              aria-pressed={isPinned}
            >
              {isPinned ? 'Unpin Pane' : 'Pin Pane'}
            </button>
          </div>
        </div>
      </div>

      {openedFromPinnedTab && !paneSwitcherVisible ? (
        <div className="rounded-panel border border-subtle bg-elevated p-4">
          <p className="text-sm text-muted">
            Pane switcher is hidden because this pane was opened from a pinned shortcut.
          </p>
          <button
            type="button"
            onClick={() => setPaneSwitcherVisible(true)}
            className="mt-3 rounded-panel border border-subtle bg-surface px-3 py-2 text-sm font-semibold text-primary"
          >
            Show pane switcher
          </button>
        </div>
      ) : null}

      {paneSwitcherVisible ? (
        <section className="rounded-panel border border-subtle bg-elevated p-4" aria-label="Pane switcher">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-primary">Pane Switcher</h3>
            <button
              type="button"
              onClick={onCreatePane}
              className="rounded-panel border border-subtle bg-surface px-3 py-2 text-xs font-semibold text-primary"
            >
              Add Pane
            </button>
          </div>

          <ul className="mt-3 space-y-2">
            {panes.map((pane, index) => {
              const selected = pane.id === activePane.id;

              return (
                <li key={pane.id} className="rounded-panel border border-subtle bg-surface p-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectPane(pane.id)}
                      className={cn(
                        'rounded-panel px-2 py-1 text-left text-sm font-semibold',
                        selected ? 'bg-accent text-on-primary' : 'text-primary',
                      )}
                      aria-current={selected ? 'page' : undefined}
                    >
                      {pane.title}
                    </button>

                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => onMovePane(pane.id, 'up')}
                        disabled={index === 0}
                        className="rounded-panel border border-subtle px-2 py-1 text-xs text-muted disabled:opacity-40"
                        aria-label={`Move ${pane.title} up`}
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        onClick={() => onMovePane(pane.id, 'down')}
                        disabled={index === panes.length - 1}
                        className="rounded-panel border border-subtle px-2 py-1 text-xs text-muted disabled:opacity-40"
                        aria-label={`Move ${pane.title} down`}
                      >
                        Down
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className="rounded-panel border border-subtle bg-elevated p-4" aria-label="Pane header controls">
        <div className="grid gap-4 lg:grid-cols-3">
          <div>
            <label htmlFor="pane-name" className="text-xs font-semibold uppercase tracking-wide text-muted">
              Pane name
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id="pane-name"
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                className="w-full rounded-panel border border-subtle bg-surface px-3 py-2 text-sm text-text"
              />
              <button
                type="button"
                onClick={() => onRenamePane(activePane.id, renameDraft)}
                className="rounded-panel border border-subtle bg-surface px-3 py-2 text-xs font-semibold text-primary"
              >
                Rename
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="pane-audience" className="text-xs font-semibold uppercase tracking-wide text-muted">
              Audience mode
            </label>
            <select
              id="pane-audience"
              value={activePane.audienceMode}
              onChange={(event) => onSetAudienceMode(activePane.id, event.target.value as AudienceMode)}
              className="mt-1 w-full rounded-panel border border-subtle bg-surface px-3 py-2 text-sm text-text"
            >
              {audienceOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="mt-2 text-xs text-muted">Current: {audienceLabels[activePane.audienceMode]}</p>
          </div>

          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Members</h4>
            <div className="mt-1 rounded-panel border border-subtle bg-surface p-2">
              <p className="text-xs text-muted">{activeMembers.join(', ') || 'No members selected.'}</p>
            </div>
          </div>
        </div>

        {activePane.audienceMode === 'custom-subset' ? (
          <fieldset className="mt-4 rounded-panel border border-subtle bg-surface p-3">
            <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted">Custom subset members</legend>
            <p className="text-xs text-muted">Only collaborators from the project header can be selected.</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {collaborators.map((collaborator) => {
                const checked = activePane.customMemberIds.includes(collaborator.id);

                return (
                  <label key={collaborator.id} className="flex items-center gap-2 text-sm text-text">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onToggleCustomMember(activePane.id, collaborator.id)}
                    />
                    <span>{collaborator.name}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        ) : null}
      </section>

      {activePane.modulesEnabled ? (
        <section className="rounded-panel border border-subtle bg-elevated p-4" aria-label="Organization area">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-primary">Organization Area</h3>
              <p className="text-xs text-muted">12-column grid. Max 6 modules. Sizes: S/M/L.</p>
            </div>
            <div className="flex items-center gap-2">
              <p className="text-xs font-semibold text-muted">
                {activePane.modules.length}/{MAX_MODULES_PER_PANE}
              </p>
              <button
                ref={addModuleButtonRef}
                type="button"
                onClick={() => setModulePickerOpen(true)}
                disabled={moduleLimitReached}
                className="rounded-panel border border-subtle bg-surface px-3 py-2 text-xs font-semibold text-primary disabled:opacity-40"
              >
                Add Module
              </button>
            </div>
          </div>

          {activePane.modules.length === 0 ? (
            <div className="mt-3 rounded-panel border border-subtle bg-surface p-4">
              <p className="text-sm text-muted">No modules in this pane yet.</p>
              <p className="text-xs text-muted">Use Add Module to place the first module in the 12-column grid.</p>
            </div>
          ) : (
            <ul className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-12" aria-label="Module grid">
              {activePane.modules.map((module) => (
                <li
                  key={module.id}
                  className={cn(
                    'rounded-panel border border-subtle bg-surface p-3',
                    getModuleColumnSpan(module.size),
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-primary">{module.label}</p>
                      <p className="mt-1 text-xs text-muted">
                        Size: {module.size} | Lens: {module.lens === 'project' ? 'project' : 'pane_scratch'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveModule(activePane.id, module.id)}
                      className="rounded-panel border border-subtle px-2 py-1 text-xs text-muted"
                      aria-label={`Remove module ${module.label}`}
                    >
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <section className="rounded-panel border border-subtle bg-elevated p-4" aria-label="Organization area disabled">
          <h3 className="text-sm font-semibold text-primary">Organization Area</h3>
          <p className="mt-1 text-sm text-muted">This pane is workspace-only. Organization modules are not enabled.</p>
        </section>
      )}

      {focusMode && activePane.modulesEnabled ? (
        <section className="rounded-panel border border-subtle bg-elevated p-4" aria-label="Focus mode toolbar">
          <h3 className="text-sm font-semibold text-primary">Focus Mode Toolbar</h3>
          <p className="mt-1 text-xs text-muted">Modules collapse into icon tools. Click an icon to open module dialog. Esc closes dialog.</p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {activePane.modules.map((module) => (
              <li key={`${module.id}-focus`}>
                <button
                  type="button"
                  onClick={(event) => {
                    focusDialogTriggerRef.current = event.currentTarget;
                    setActiveModuleDialog(module);
                  }}
                  className="rounded-panel border border-subtle bg-surface px-3 py-2 text-xs font-semibold text-primary"
                  aria-label={`Open ${module.label} in focus dialog`}
                >
                  {moduleIcon(module.label)}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {activePane.workspaceEnabled ? (
        <section className="rounded-panel border border-subtle bg-elevated p-4" aria-label="Creative workspace">
          <h3 className="text-sm font-semibold text-primary">Creative Workspace</h3>
          <p className="mt-1 text-xs text-muted">Workspace Surface placeholder. Lexical is intentionally not implemented in this wireframe.</p>
          <div className="mt-3 min-h-56 rounded-panel border border-subtle bg-surface p-4">
            <p className="text-sm text-text">Workspace Surface</p>
            <ul className="mt-3 space-y-1 text-xs text-muted">
              <li>Boundary: typed embeds only (TaskRef, EventRef, FileRef, PersonRef).</li>
              <li>Doc binding mode: {activePane.docBindingMode}.</li>
              <li>Pane ownership: one workspace doc per pane in v1.</li>
            </ul>
          </div>
        </section>
      ) : (
        <section className="rounded-panel border border-subtle bg-elevated p-4" aria-label="Creative workspace disabled">
          <h3 className="text-sm font-semibold text-primary">Creative Workspace</h3>
          <p className="mt-1 text-sm text-muted">This pane is modules-only. No workspace surface is enabled.</p>
        </section>
      )}

      <AccessibleDialog
        open={modulePickerOpen}
        title="Module Picker"
        description="Select a module type to add to this pane organization area."
        onClose={() => setModulePickerOpen(false)}
        triggerRef={addModuleButtonRef}
      >
        <div className="space-y-2">
          {moduleTemplates.map((template) => (
            <div key={template.type} className="flex items-center justify-between gap-2 rounded-panel border border-subtle bg-surface p-3">
              <div>
                <p className="text-sm font-semibold text-primary">{template.label}</p>
                <p className="text-xs text-muted">
                  Default size {template.defaultSize} | Lens {template.defaultLens}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onAddModule(activePane.id, template);
                  setModulePickerOpen(false);
                }}
                disabled={moduleLimitReached}
                className="rounded-panel border border-subtle px-3 py-1.5 text-xs font-semibold text-primary disabled:opacity-40"
              >
                Add
              </button>
            </div>
          ))}
        </div>
      </AccessibleDialog>

      <AccessibleDialog
        open={activeModuleDialog !== null}
        title={activeModuleDialog ? `${activeModuleDialog.label} Module` : 'Module'}
        description="Focus mode module dialog for quick interaction."
        onClose={() => setActiveModuleDialog(null)}
        triggerRef={focusDialogTriggerRef}
      >
        {activeModuleDialog ? (
          <div className="space-y-3">
            <p className="text-sm text-text">
              This is a wireframe module dialog. Use it for quick inspection and lightweight interactions while staying in the workspace context.
            </p>
            <div className="rounded-panel border border-subtle bg-surface p-3 text-xs text-muted">
              <p>Module type: {activeModuleDialog.type}</p>
              <p>Size tier: {activeModuleDialog.size}</p>
              <p>Lens: {activeModuleDialog.lens}</p>
            </div>
            <div className="flex gap-2">
              <button type="button" className="rounded-panel border border-subtle bg-surface px-3 py-2 text-xs font-semibold text-primary">
                Inspect
              </button>
              <button type="button" className="rounded-panel border border-subtle bg-surface px-3 py-2 text-xs font-semibold text-primary">
                Drag Reference
              </button>
              <button
                type="button"
                onClick={() => setActiveModuleDialog(null)}
                className="rounded-panel border border-subtle bg-surface px-3 py-2 text-xs font-semibold text-primary"
              >
                Close
              </button>
            </div>
          </div>
        ) : null}
      </AccessibleDialog>
    </section>
  );
};
