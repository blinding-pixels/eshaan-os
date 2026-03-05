import { AccessDeniedView } from '../auth/AccessDeniedView';
import { ModuleGrid, type ContractModuleConfig } from './ModuleGrid';
import type { HubPaneSummary } from '../../services/hubContractApi';

interface WorkViewProps {
  pane: HubPaneSummary | null;
  accessDenied?: boolean;
  onSelectPane: (paneId: string) => void;
  onUpdatePane: (paneId: string, payload: { name?: string; pinned?: boolean; sort_order?: number; layout_config?: Record<string, unknown> }) => Promise<void>;
  onOpenRecordInspector?: (recordId: string) => void;
}

const parseModules = (layoutConfig: Record<string, unknown>): ContractModuleConfig[] => {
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

export const WorkView = ({ pane, accessDenied = false, onSelectPane, onUpdatePane, onOpenRecordInspector }: WorkViewProps) => {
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

  const saveModules = async (nextModules: ContractModuleConfig[]) => {
    await onUpdatePane(pane.pane_id, {
      layout_config: {
        ...pane.layout_config,
        modules: serializeModules(nextModules),
      },
    });
  };

  const handleAddModule = (moduleType: string) => {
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
              onClick={() => void onUpdatePane(pane.pane_id, { pinned: !pane.pinned })}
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
              id="pane-name-input"
              defaultValue={pane.name}
              onBlur={(event) => {
                const nextName = event.target.value.trim();
                if (nextName && nextName !== pane.name) {
                  void onUpdatePane(pane.pane_id, { name: nextName });
                }
              }}
              className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
            />
          </label>
        </div>
      </header>

      <ModuleGrid
        modules={modules}
        onAddModule={handleAddModule}
        onRemoveModule={handleRemoveModule}
        onSetModuleLens={handleSetModuleLens}
        renderModuleBody={(module) => {
          if (module.module_type === 'table' || module.module_type === 'kanban' || module.module_type === 'calendar') {
            return (
              <button
                type="button"
                className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                onClick={() => {
                  if (onOpenRecordInspector) {
                    onOpenRecordInspector('');
                  }
                }}
              >
                Open inspector
              </button>
            );
          }
          return <p>{module.module_type} module</p>;
        }}
      />

      <section className="rounded-panel border border-subtle bg-elevated p-4">
        <h3 className="heading-4 text-primary">Workspace Doc</h3>
        <p className="mt-1 text-sm text-muted">Doc ID: {pane.doc_id || 'missing'}</p>
        <p className="mt-1 text-xs text-muted">
          Collab room identity must be doc_id, and access checks must enforce project + pane membership.
        </p>
      </section>
    </section>
  );
};
