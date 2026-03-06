import { useRef, useState } from 'react';
import { AccessDeniedView } from '../auth/AccessDeniedView';
import { ModuleGrid, type ContractModuleConfig } from './ModuleGrid';
import type { HubPaneSummary } from '../../services/hubContractApi';

interface WorkViewProps {
  pane: HubPaneSummary | null;
  accessDenied?: boolean;
  showWorkspaceDocPlaceholder?: boolean;
  onSelectPane: (paneId: string) => void;
  onUpdatePane: (paneId: string, payload: { name?: string; pinned?: boolean; sort_order?: number; layout_config?: Record<string, unknown> }) => Promise<void>;
}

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

export const WorkView = ({
  pane,
  accessDenied = false,
  showWorkspaceDocPlaceholder = true,
  onSelectPane,
  onUpdatePane,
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
          if (module.module_type === 'table' || module.module_type === 'kanban' || module.module_type === 'calendar') {
            return (
              <p className="text-xs text-muted">
                Inspector entry point is contextual inside this module (row/card/event item).
              </p>
            );
          }
          return <p>{module.module_type} module</p>;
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
