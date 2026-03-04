import { useMemo, useRef, useState } from 'react';
import {
  AccessibleDialog,
  Button,
  Card,
  CheckboxField,
  CheckboxGroup,
  InlineNotice,
} from '../primitives';
import { FocusModeToolbar } from './FocusModeToolbar';
import { ModuleGrid } from './ModuleGrid';
import { PaneHeaderControls } from './PaneHeaderControls';
import { PaneSwitcher } from './PaneSwitcher';
import { MAX_MODULES_PER_PANE, moduleTemplates } from './mockProjectSpace';
import type { AudienceMode, Collaborator, ModuleTemplate, WorkPane } from './types';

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
  onSetPaneRegions: (paneId: string, nextRegions: { modulesEnabled: boolean; workspaceEnabled: boolean }) => void;
  onTogglePin: (paneId: string) => void;
  onAddModule: (paneId: string, template: ModuleTemplate) => void;
  onRemoveModule: (paneId: string, moduleId: string) => void;
  onSetModuleLens: (paneId: string, moduleId: string, nextLens: 'project' | 'pane_scratch') => void;
}

const audienceOptions: Array<{ id: AudienceMode; label: string }> = [
  { id: 'project', label: 'Project' },
  { id: 'personal', label: 'Personal' },
  { id: 'custom', label: 'Custom' },
];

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
  onSetPaneRegions,
  onTogglePin,
  onAddModule,
  onRemoveModule,
  onSetModuleLens,
}: WorkViewProps) => {
  const [paneSwitcherDismissed, setPaneSwitcherDismissed] = useState(openedFromPinnedTab);
  const [focusMode, setFocusMode] = useState(false);
  const [modulePickerOpen, setModulePickerOpen] = useState(false);
  const [activeFocusModuleId, setActiveFocusModuleId] = useState<string | null>(null);

  const addModuleButtonRef = useRef<HTMLButtonElement | null>(null);

  const activePane = useMemo(
    () => panes.find((pane) => pane.id === activePaneId) ?? null,
    [activePaneId, panes],
  );
  const paneSwitcherVisible = !openedFromPinnedTab || !paneSwitcherDismissed;

  const memberLookup = useMemo(
    () => Object.fromEntries(collaborators.map((collaborator) => [collaborator.id, collaborator.name])),
    [collaborators],
  );

  if (panes.length === 0) {
    return (
      <section id="project-panel-work" role="tabpanel" aria-labelledby="project-tab-work" className="space-y-4">
        <Card>
          <h2 className="heading-2 text-primary">Work</h2>
          <p className="mt-2 text-sm text-muted">No panes configured yet.</p>
          <Button type="button" onClick={onCreatePane} className="mt-3">
            Create first pane
          </Button>
        </Card>
      </section>
    );
  }

  if (!activePane) {
    return (
      <section id="project-panel-work" role="tabpanel" aria-labelledby="project-tab-work" className="space-y-4">
        <Card className="border-danger bg-danger-subtle">
          <h2 className="heading-2 text-danger">Pane not found</h2>
          <p className="mt-2 text-sm text-danger">The requested pane does not exist in this project space.</p>
          <Button type="button" variant="danger" onClick={() => onSelectPane(panes[0].id)} className="mt-3">
            Open first available pane
          </Button>
        </Card>
      </section>
    );
  }

  const moduleLimitReached = activePane.modules.length >= MAX_MODULES_PER_PANE;
  const currentUserName = memberLookup['current-user'] ?? 'Current User';

  const activeMembers =
    activePane.audienceMode === 'project'
      ? collaborators.map((member) => member.name)
      : activePane.audienceMode === 'personal'
        ? [currentUserName]
        : activePane.customMemberIds.map((memberId) => memberLookup[memberId]).filter(Boolean);

  return (
    <section id="project-panel-work" role="tabpanel" aria-labelledby="project-tab-work" className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="heading-2 text-primary">Work</h2>
            <p className="text-sm text-muted">Route-level pane selection is active at /projects/{projectId}/work/:paneId.</p>
          </div>

          <Button type="button" size="sm" onClick={onCreatePane}>
            Add Pane
          </Button>
        </div>
      </Card>

      {openedFromPinnedTab && !paneSwitcherVisible ? (
        <InlineNotice
          title="Pinned Pane Shortcut"
          action={
            <Button type="button" size="sm" onClick={() => setPaneSwitcherDismissed(false)}>
              Show pane switcher
            </Button>
          }
        >
          Pane switcher is hidden because this pane was opened from a pinned shortcut.
        </InlineNotice>
      ) : null}

      {paneSwitcherVisible ? (
        <Card aria-label="Pane switcher">
          <PaneSwitcher
            panes={panes.map((pane, index) => ({
              id: pane.id,
              label: pane.title,
              shortcutNumber: index + 1,
            }))}
            activePaneId={activePane.id}
            onPaneChange={onSelectPane}
            onMovePane={onMovePane}
          />
        </Card>
      ) : null}

      <Card aria-label="Pane header controls" className="space-y-3">
        <PaneHeaderControls
          paneName={activePane.title}
          onRename={(nextValue) => onRenamePane(activePane.id, nextValue)}
          isPinned={isPinned}
          onPinToggle={() => onTogglePin(activePane.id)}
          isFocusMode={focusMode}
          onFocusToggle={() => setFocusMode((current) => !current)}
          audience={activePane.audienceMode}
          audienceOptions={audienceOptions}
          onAudienceChange={(nextAudience) => onSetAudienceMode(activePane.id, nextAudience)}
          regions={[
            {
              id: 'modules',
              label: 'Organization Area',
              enabled: activePane.modulesEnabled,
              disabled: !activePane.workspaceEnabled && activePane.modulesEnabled,
            },
            {
              id: 'workspace',
              label: 'Creative Workspace',
              enabled: activePane.workspaceEnabled,
              disabled: !activePane.modulesEnabled && activePane.workspaceEnabled,
            },
          ]}
          onRegionToggle={(regionId, nextEnabled) => {
            onSetPaneRegions(activePane.id, {
              modulesEnabled: regionId === 'modules' ? nextEnabled : activePane.modulesEnabled,
              workspaceEnabled: regionId === 'workspace' ? nextEnabled : activePane.workspaceEnabled,
            });
          }}
        />

        <p className="text-xs text-muted">Members: {activeMembers.join(', ') || 'No members selected.'}</p>
      </Card>

      {activePane.audienceMode === 'custom' ? (
        <CheckboxGroup
          legend="Custom pane members"
          description="Members must be chosen from project collaborators."
        >
          <div className="grid gap-2 sm:grid-cols-2">
            {collaborators.map((collaborator) => {
              const checked = activePane.customMemberIds.includes(collaborator.id);
              return (
                <CheckboxField
                  key={collaborator.id}
                  id={`custom-member-${collaborator.id}`}
                  checked={checked}
                  onCheckedChange={() => onToggleCustomMember(activePane.id, collaborator.id)}
                  label={collaborator.name}
                />
              );
            })}
          </div>
        </CheckboxGroup>
      ) : null}

      {activePane.modulesEnabled ? (
        <Card aria-label="Organization area" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-primary">Organization Area</h3>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted">
                {activePane.modules.length}/{MAX_MODULES_PER_PANE}
              </span>
              <Button
                ref={addModuleButtonRef}
                type="button"
                size="sm"
                onClick={() => setModulePickerOpen(true)}
                disabled={moduleLimitReached}
              >
                Add Module
              </Button>
            </div>
          </div>

          <ModuleGrid
            modules={activePane.modules}
            maxModules={MAX_MODULES_PER_PANE}
            onAddModule={() => setModulePickerOpen(true)}
            onDeleteModule={(moduleId) => onRemoveModule(activePane.id, moduleId)}
            onSetModuleLens={(moduleId, nextLens) => onSetModuleLens(activePane.id, moduleId, nextLens)}
          />
        </Card>
      ) : (
        <Card aria-label="Organization area disabled">
          <h3 className="text-sm font-semibold text-primary">Organization Area</h3>
          <p className="mt-1 text-sm text-muted">This pane is workspace-only. Organization modules are not enabled.</p>
        </Card>
      )}

      {focusMode && activePane.modulesEnabled ? (
        <FocusModeToolbar
          visible={focusMode}
          modules={activePane.modules}
          activeModuleId={activeFocusModuleId}
          onActiveModuleChange={setActiveFocusModuleId}
        />
      ) : null}

      {activePane.workspaceEnabled ? (
        <Card aria-label="Creative workspace">
          <h3 className="text-sm font-semibold text-primary">Creative Workspace</h3>
          <p className="mt-1 text-xs text-muted">Typed embeds only. Deterministic node serialization boundary.</p>
          <div className="mt-3 min-h-56 rounded-panel border border-subtle bg-surface p-4">
            <p className="text-sm text-text">Workspace Surface</p>
            <ul className="mt-3 space-y-1 text-xs text-muted">
              <li>Boundary: typed embeds only (TaskRef, EventRef, FileRef, PersonRef).</li>
              <li>Doc binding mode: {activePane.docBindingMode}.</li>
              <li>Pane ownership: one workspace doc per pane in v1.</li>
            </ul>
          </div>
        </Card>
      ) : (
        <Card aria-label="Creative workspace disabled">
          <h3 className="text-sm font-semibold text-primary">Creative Workspace</h3>
          <p className="mt-1 text-sm text-muted">This pane is modules-only. No workspace surface is enabled.</p>
        </Card>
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
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  onAddModule(activePane.id, template);
                  setModulePickerOpen(false);
                }}
                disabled={moduleLimitReached}
              >
                Add
              </Button>
            </div>
          ))}
        </div>
      </AccessibleDialog>
    </section>
  );
};
