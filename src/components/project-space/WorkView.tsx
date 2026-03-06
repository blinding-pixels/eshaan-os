import { Suspense, lazy, useRef, useState } from 'react';
import { AccessDeniedView } from '../auth/AccessDeniedView';
import { ModuleGrid, type ContractModuleConfig } from './ModuleGrid';
import type { HubCollectionField, HubPaneSummary, HubRecordSummary } from '../../services/hubContractApi';
import type { CalendarScope } from './CalendarModuleSkin';
import type { FilesModuleItem } from './FilesModuleSkin';
import { ModuleLoadingState } from './ModuleFeedback';
import { TimelineFeed, type TimelineCluster, type TimelineEventType } from './TimelineFeed';

interface WorkViewProps {
  pane: HubPaneSummary | null;
  accessDenied?: boolean;
  showWorkspaceDocPlaceholder?: boolean;
  onSelectPane: (paneId: string) => void;
  onUpdatePane: (paneId: string, payload: { name?: string; pinned?: boolean; sort_order?: number; layout_config?: Record<string, unknown> }) => Promise<void>;
  onOpenRecord?: (recordId: string) => void;
  moduleRuntime?: Partial<WorkViewModuleRuntime>;
}

export interface WorkViewTableRuntime {
  schema: {
    collection_id: string;
    name: string;
    fields: HubCollectionField[];
  } | null;
  records: HubRecordSummary[];
  loading: boolean;
}

export interface WorkViewKanbanRuntime {
  groups: Array<{ id: string; label: string; records: HubRecordSummary[] }>;
  groupOptions: Array<{ id: string; label: string }>;
  loading: boolean;
  groupingConfigured: boolean;
  groupingMessage?: string;
  metadataFieldIds?: {
    priority?: string | null;
    assignee?: string | null;
    dueDate?: string | null;
  };
  onMoveRecord: (recordId: string, nextGroup: string) => void;
}

export interface WorkViewCalendarRuntime {
  events: Array<{
    record_id: string;
    title: string;
    event_state: {
      start_dt: string;
      end_dt: string;
      timezone: string;
      location: string | null;
      updated_at: string;
    };
    participants: Array<{ user_id: string; role: string | null }>;
  }>;
  loading: boolean;
  scope: CalendarScope;
  onScopeChange: (scope: CalendarScope) => void;
}

export interface WorkViewFilesRuntime {
  paneFiles: FilesModuleItem[];
  projectFiles: FilesModuleItem[];
  onUpload: (files: File[]) => void;
  onOpenFile: (file: FilesModuleItem) => void;
}

export interface WorkViewInboxRuntime {
  storageKey: string;
  onCreateCapture: (intent: 'inbox' | 'project-task' | 'reminder' | 'event', seedText?: string) => void;
}

export interface WorkViewTimelineRuntime {
  clusters: TimelineCluster[];
  activeFilters: TimelineEventType[];
  loading: boolean;
  hasMore: boolean;
  onFilterToggle: (type: TimelineEventType) => void;
  onLoadMore: () => void;
  onItemClick: (recordId: string, recordType: string) => void;
}

export interface WorkViewModuleRuntime {
  table: WorkViewTableRuntime;
  kanban: WorkViewKanbanRuntime;
  calendar: WorkViewCalendarRuntime;
  files: WorkViewFilesRuntime;
  inbox: WorkViewInboxRuntime;
  timeline: WorkViewTimelineRuntime;
}

const TableModuleSkin = lazy(async () => {
  const module = await import('./TableModuleSkin');
  return { default: module.TableModuleSkin };
});

const KanbanModuleSkin = lazy(async () => {
  const module = await import('./KanbanModuleSkin');
  return { default: module.KanbanModuleSkin };
});

const CalendarModuleSkin = lazy(async () => {
  const module = await import('./CalendarModuleSkin');
  return { default: module.CalendarModuleSkin };
});

const FilesModuleSkin = lazy(async () => {
  const module = await import('./FilesModuleSkin');
  return { default: module.FilesModuleSkin };
});

const InboxCaptureModuleSkin = lazy(async () => {
  const module = await import('./InboxCaptureModuleSkin');
  return { default: module.InboxCaptureModuleSkin };
});

const parseModules = (layoutConfig: Record<string, unknown> | null | undefined): ContractModuleConfig[] => {
  if (!layoutConfig || typeof layoutConfig !== 'object' || Array.isArray(layoutConfig)) {
    return [];
  }
  const raw = Array.isArray(layoutConfig.modules) ? layoutConfig.modules : [];
  const modules: ContractModuleConfig[] = [];

  for (const [index, candidate] of raw.entries()) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      continue;
    }

    const value = candidate as Record<string, unknown>;
    const sizeTier = value.size_tier;
    const lens = value.lens;

    modules.push({
      module_instance_id:
        typeof value.module_instance_id === 'string' && value.module_instance_id
          ? value.module_instance_id
          : `module-${index + 1}`,
      module_type: typeof value.module_type === 'string' ? value.module_type : 'unknown',
      size_tier: sizeTier === 'S' || sizeTier === 'M' || sizeTier === 'L' ? sizeTier : 'M',
      lens: lens === 'pane_scratch' ? 'pane_scratch' : 'project',
    });
  }

  return modules;
};

const serializeModules = (modules: ContractModuleConfig[]): Array<Record<string, unknown>> =>
  modules.map((module) => ({
    module_instance_id: module.module_instance_id,
    module_type: module.module_type,
    size_tier: module.size_tier,
    lens: module.lens,
  }));

const MAX_MODULES_PER_PANE = 6;

const EMPTY_RUNTIME: WorkViewModuleRuntime = {
  table: {
    schema: null,
    records: [],
    loading: false,
  },
  kanban: {
    groups: [],
    groupOptions: [],
    loading: false,
    groupingConfigured: false,
    groupingMessage: 'No kanban view found yet.',
    onMoveRecord: () => undefined,
  },
  calendar: {
    events: [],
    loading: false,
    scope: 'relevant',
    onScopeChange: () => undefined,
  },
  files: {
    paneFiles: [],
    projectFiles: [],
    onUpload: () => undefined,
    onOpenFile: () => undefined,
  },
  inbox: {
    storageKey: 'hub:capture:default',
    onCreateCapture: () => undefined,
  },
  timeline: {
    clusters: [],
    activeFilters: ['task', 'event', 'milestone', 'file', 'workspace'],
    loading: false,
    hasMore: false,
    onFilterToggle: () => undefined,
    onLoadMore: () => undefined,
    onItemClick: () => undefined,
  },
};

export const WorkView = ({
  pane,
  accessDenied = false,
  showWorkspaceDocPlaceholder = true,
  onSelectPane,
  onUpdatePane,
  onOpenRecord,
  moduleRuntime,
}: WorkViewProps) => {
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const [pendingModuleSaves, setPendingModuleSaves] = useState(0);
  const [moduleError, setModuleError] = useState<string | null>(null);

  if (accessDenied) {
    return <AccessDeniedView message="Pane membership is required for this workspace." />;
  }

  if (!pane) {
    return (
      <section className="rounded-panel border border-subtle bg-elevated p-4">
        <p className="text-sm text-muted">No pane selected.</p>
      </section>
    );
  }

  const mergedRuntime: WorkViewModuleRuntime = {
    ...EMPTY_RUNTIME,
    ...moduleRuntime,
    table: {
      ...EMPTY_RUNTIME.table,
      ...moduleRuntime?.table,
    },
    kanban: {
      ...EMPTY_RUNTIME.kanban,
      ...moduleRuntime?.kanban,
    },
    calendar: {
      ...EMPTY_RUNTIME.calendar,
      ...moduleRuntime?.calendar,
    },
    files: {
      ...EMPTY_RUNTIME.files,
      ...moduleRuntime?.files,
    },
    inbox: {
      ...EMPTY_RUNTIME.inbox,
      ...moduleRuntime?.inbox,
    },
    timeline: {
      ...EMPTY_RUNTIME.timeline,
      ...moduleRuntime?.timeline,
    },
  };

  const modules = parseModules(pane.layout_config);
  const isSavingModules = pendingModuleSaves > 0;

  const saveModules = (nextModules: ContractModuleConfig[]) => {
    setModuleError(null);
    setPendingModuleSaves((count) => count + 1);
    saveChainRef.current = saveChainRef.current
      .then(async () => {
        await onUpdatePane(pane.pane_id, {
          layout_config: {
            ...pane.layout_config,
            modules: serializeModules(nextModules),
          },
        });
      })
      .catch((error) => {
        setModuleError(error instanceof Error ? error.message : 'Module layout update failed.');
      })
      .finally(() => {
        setPendingModuleSaves((count) => Math.max(0, count - 1));
      });
    return saveChainRef.current;
  };

  const runPaneUpdate = (payload: { name?: string; pinned?: boolean; sort_order?: number; layout_config?: Record<string, unknown> }) => {
    setModuleError(null);
    void onUpdatePane(pane.pane_id, payload).catch((error) => {
      setModuleError(error instanceof Error ? error.message : 'Pane update failed.');
    });
  };

  const handleAddModule = (moduleType: string) => {
    if (modules.length >= MAX_MODULES_PER_PANE) {
      setModuleError(`A pane supports up to ${MAX_MODULES_PER_PANE} modules.`);
      return;
    }

    const nextModules: ContractModuleConfig[] = [
      ...modules,
      {
        module_instance_id: `${moduleType}-${Date.now()}`,
        module_type: moduleType,
        size_tier: 'M',
        lens: 'project',
      },
    ];
    void saveModules(nextModules);
  };

  const handleRemoveModule = (moduleInstanceId: string) => {
    const nextModules = modules.filter((module) => module.module_instance_id !== moduleInstanceId);
    void saveModules(nextModules);
  };

  const handleSetModuleLens = (moduleInstanceId: string, lens: 'project' | 'pane_scratch') => {
    const nextModules = modules.map((module) =>
      module.module_instance_id === moduleInstanceId
        ? {
            ...module,
            lens,
          }
        : module,
    );
    void saveModules(nextModules);
  };

  return (
    <section className="space-y-4">
      <header className="rounded-panel border border-subtle bg-elevated p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="heading-3 text-primary">{pane.name}</h2>
            <p className="text-sm text-muted">Pane and doc access are server-gated by pane membership.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
              onClick={() => runPaneUpdate({ pinned: !pane.pinned })}
            >
              {pane.pinned ? 'Unpin' : 'Pin'}
            </button>
            <button
              type="button"
              className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
              onClick={() => onSelectPane(pane.pane_id)}
            >
              Open pane route
            </button>
          </div>
        </div>

        <div className="mt-3">
          <label className="flex flex-col gap-1 text-xs text-muted" htmlFor="pane-name-input">
            Pane name
            <input
              key={pane.pane_id}
              id="pane-name-input"
              defaultValue={pane.name}
              onBlur={(event) => {
                const nextName = event.target.value.trim();
                if (nextName && nextName !== pane.name) {
                  runPaneUpdate({ name: nextName });
                }
              }}
              className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
            />
          </label>
        </div>
        {moduleError ? <p className="mt-2 text-xs text-danger">{moduleError}</p> : null}
      </header>

      <ModuleGrid
        modules={modules}
        onAddModule={handleAddModule}
        onRemoveModule={handleRemoveModule}
        onSetModuleLens={handleSetModuleLens}
        disableAdd={modules.length >= MAX_MODULES_PER_PANE || isSavingModules}
        disableMutations={isSavingModules}
        renderModuleBody={(module) => {
          if (module.module_type === 'table') {
            return (
              <Suspense fallback={<ModuleLoadingState label="Loading table module" rows={6} />}>
                <TableModuleSkin
                  schema={mergedRuntime.table.schema}
                  records={mergedRuntime.table.records}
                  loading={mergedRuntime.table.loading}
                  onOpenRecord={(recordId) => onOpenRecord?.(recordId)}
                />
              </Suspense>
            );
          }

          if (module.module_type === 'kanban') {
            return (
              <Suspense fallback={<ModuleLoadingState label="Loading kanban module" rows={5} />}>
                <KanbanModuleSkin
                  groups={mergedRuntime.kanban.groups}
                  groupOptions={mergedRuntime.kanban.groupOptions}
                  loading={mergedRuntime.kanban.loading}
                  groupingConfigured={mergedRuntime.kanban.groupingConfigured}
                  groupingMessage={mergedRuntime.kanban.groupingMessage}
                  metadataFieldIds={mergedRuntime.kanban.metadataFieldIds}
                  onOpenRecord={(recordId) => onOpenRecord?.(recordId)}
                  onMoveRecord={mergedRuntime.kanban.onMoveRecord}
                />
              </Suspense>
            );
          }

          if (module.module_type === 'calendar') {
            return (
              <Suspense fallback={<ModuleLoadingState label="Loading calendar module" rows={5} />}>
                <CalendarModuleSkin
                  events={mergedRuntime.calendar.events}
                  loading={mergedRuntime.calendar.loading}
                  scope={mergedRuntime.calendar.scope}
                  onScopeChange={mergedRuntime.calendar.onScopeChange}
                  onOpenRecord={(recordId) => onOpenRecord?.(recordId)}
                />
              </Suspense>
            );
          }

          if (module.module_type === 'files') {
            return (
              <Suspense fallback={<ModuleLoadingState label="Loading files module" rows={4} />}>
                <FilesModuleSkin
                  sizeTier={module.size_tier}
                  files={module.lens === 'project' ? mergedRuntime.files.projectFiles : mergedRuntime.files.paneFiles}
                  onUpload={mergedRuntime.files.onUpload}
                  onOpenFile={mergedRuntime.files.onOpenFile}
                />
              </Suspense>
            );
          }

          if (module.module_type === 'inbox') {
            return (
              <Suspense fallback={<ModuleLoadingState label="Loading inbox module" rows={5} />}>
                <InboxCaptureModuleSkin
                  key={`${mergedRuntime.inbox.storageKey}:${pane.pane_id}:${module.module_instance_id}`}
                  sizeTier={module.size_tier}
                  storageKey={`${mergedRuntime.inbox.storageKey}:${pane.pane_id}:${module.module_instance_id}`}
                  onCreateCapture={mergedRuntime.inbox.onCreateCapture}
                />
              </Suspense>
            );
          }

          if (module.module_type === 'timeline') {
            return (
              <TimelineFeed
                clusters={mergedRuntime.timeline.clusters}
                activeFilters={mergedRuntime.timeline.activeFilters}
                isLoading={mergedRuntime.timeline.loading}
                hasMore={mergedRuntime.timeline.hasMore}
                onFilterToggle={mergedRuntime.timeline.onFilterToggle}
                onLoadMore={mergedRuntime.timeline.onLoadMore}
                onItemClick={mergedRuntime.timeline.onItemClick}
              />
            );
          }

          return <p className="text-xs text-muted">{module.module_type} module</p>;
        }}
      />

      {showWorkspaceDocPlaceholder ? (
        <section className="rounded-panel border border-subtle bg-elevated p-4">
          <h3 className="heading-4 text-primary">Workspace Doc</h3>
          <p className="mt-1 text-sm text-muted">Doc ID: {pane.doc_id || 'missing'}</p>
          <p className="mt-1 text-xs text-muted">
            Collab room identity must be doc_id, and access checks must enforce project + pane membership.
          </p>
        </section>
      ) : null}
    </section>
  );
};
