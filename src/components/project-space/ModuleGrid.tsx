import type { ReactNode } from 'react';

export type ContractModuleLens = 'project' | 'pane_scratch';

export interface ContractModuleConfig {
  module_instance_id: string;
  module_type: string;
  size_tier: 'S' | 'M' | 'L';
  lens: ContractModuleLens;
}

interface ModuleGridProps {
  modules: ContractModuleConfig[];
  onAddModule: (moduleType: string) => void;
  onRemoveModule: (moduleInstanceId: string) => void;
  onSetModuleLens: (moduleInstanceId: string, lens: ContractModuleLens) => void;
  disableAdd?: boolean;
  disableMutations?: boolean;
  renderModuleBody?: (module: ContractModuleConfig) => ReactNode;
}

const sizeClass: Record<ContractModuleConfig['size_tier'], string> = {
  S: 'md:col-span-3',
  M: 'md:col-span-6',
  L: 'md:col-span-12',
};

const moduleTypes = ['table', 'kanban', 'calendar', 'timeline', 'files', 'inbox'];

export const ModuleGrid = ({
  modules,
  onAddModule,
  onRemoveModule,
  onSetModuleLens,
  disableAdd = false,
  disableMutations = false,
  renderModuleBody,
}: ModuleGridProps) => {
  return (
    <section className="space-y-3" aria-label="Pane organization modules">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
        {modules.map((module) => (
          <article
            key={module.module_instance_id}
            data-testid="module-card"
            className={`rounded-panel border border-subtle bg-elevated p-3 ${sizeClass[module.size_tier]}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-primary">{module.module_type}</p>
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs text-muted" htmlFor={`module-lens-${module.module_instance_id}`}>
                  Lens
                </label>
                <select
                  id={`module-lens-${module.module_instance_id}`}
                  value={module.lens}
                  disabled={disableMutations}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === 'project' || value === 'pane_scratch') {
                      onSetModuleLens(module.module_instance_id, value);
                    }
                  }}
                  className="rounded-panel border border-border-muted bg-surface px-2 py-1 text-xs text-text"
                >
                  <option value="project">project</option>
                  <option value="pane_scratch">pane_scratch</option>
                </select>
                <button
                  type="button"
                  disabled={disableMutations}
                  onClick={() => onRemoveModule(module.module_instance_id)}
                  className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Remove
                </button>
              </div>
            </div>
            <div className="mt-3 text-sm text-muted">
              {renderModuleBody ? renderModuleBody(module) : `Module: ${module.module_type}`}
            </div>
          </article>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {moduleTypes.map((moduleType) => (
          <button
            key={moduleType}
            type="button"
            aria-label={`Add module: ${moduleType}`}
            data-testid={`add-module-${moduleType}`}
            disabled={disableAdd}
            onClick={() => onAddModule(moduleType)}
            className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            Add module: {moduleType}
          </button>
        ))}
      </div>
    </section>
  );
};
