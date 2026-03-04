import { useMemo, useRef, useState } from 'react';
import { AlertDialog, Button } from '../primitives';
import type { ModuleLens, PaneModule } from './types';
import { ModuleLensControl } from './ModuleLensControl';
import { cn } from '../../lib/cn';

const COLUMN_SPAN: Record<PaneModule['size'], number> = { S: 3, M: 6, L: 9 };
const MIN_HEIGHT_CLASS: Record<PaneModule['size'], string> = {
  S: 'min-h-44',
  M: 'min-h-56',
  L: 'min-h-72',
};
const SPAN_CLASS: Record<PaneModule['size'], string> = {
  S: 'md:col-span-3',
  M: 'md:col-span-6',
  L: 'md:col-span-9',
};
const ORPHAN_SPAN_CLASS: Record<number, string> = {
  1: 'md:col-span-1',
  2: 'md:col-span-2',
  3: 'md:col-span-3',
  4: 'md:col-span-4',
  5: 'md:col-span-5',
  6: 'md:col-span-6',
  7: 'md:col-span-7',
  8: 'md:col-span-8',
  9: 'md:col-span-9',
  10: 'md:col-span-10',
  11: 'md:col-span-11',
};

const TOTAL_COLS = 12;

const MODULE_TYPE_ACCENT: Record<string, string> = {
  calendar: 'bg-sky-300',
  tasks: 'bg-orange-300',
  timeline: 'bg-pink-300',
  files: 'bg-emerald-300',
  workspaces: 'bg-violet-300',
  people: 'bg-amber-300',
  notifications: 'bg-slate-300',
};

interface ModuleGridProps {
  modules: PaneModule[];
  maxModules: number;
  onAddModule: () => void;
  onDeleteModule: (moduleId: string) => void;
  onSetModuleLens: (moduleId: string, nextLens: ModuleLens) => void;
  renderModuleBody?: (module: PaneModule) => React.ReactNode;
}

const computeOrphanCols = (modules: PaneModule[], includeAddButton: boolean): number => {
  const moduleSpanTotal = modules.reduce((acc, module) => acc + COLUMN_SPAN[module.size], 0);
  const withAddSpan = includeAddButton ? moduleSpanTotal + 3 : moduleSpanTotal;
  const remainder = withAddSpan % TOTAL_COLS;
  return remainder === 0 ? 0 : TOTAL_COLS - remainder;
};

export const ModuleGrid = ({
  modules,
  maxModules,
  onAddModule,
  onDeleteModule,
  onSetModuleLens,
  renderModuleBody,
}: ModuleGridProps) => {
  const atMax = modules.length >= maxModules;
  const orphanCols = useMemo(() => computeOrphanCols(modules, !atMax), [atMax, modules]);

  const [pendingDelete, setPendingDelete] = useState<PaneModule | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-12" aria-label="Module grid">
        {modules.map((module) => {
          const accentClass = MODULE_TYPE_ACCENT[module.type] ?? 'bg-muted';

          return (
            <article
              key={module.id}
              className={cn(
                'group rounded-panel border border-subtle bg-elevated',
                SPAN_CLASS[module.size],
                MIN_HEIGHT_CLASS[module.size],
              )}
            >
              <header className="flex items-center gap-2 border-b border-subtle px-3 py-2">
                <span className={cn('h-2 w-2 rounded-full', accentClass)} aria-hidden="true" />
                <h4 className="text-sm font-semibold text-text">{module.label}</h4>
                <div className="ml-auto flex items-center gap-1">
                  <ModuleLensControl
                    moduleLabel={module.label}
                    lens={module.lens}
                    onChange={(nextLens) => onSetModuleLens(module.id, nextLens)}
                  />
                  <button
                    type="button"
                    aria-label={`Delete ${module.label}`}
                    onClick={(event) => {
                      deleteTriggerRef.current = event.currentTarget;
                      setPendingDelete(module);
                    }}
                    className="h-7 w-7 rounded-control border border-transparent text-base text-muted opacity-0 transition-all hover:border-danger hover:text-danger group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    −
                  </button>
                </div>
              </header>
              <div className="p-3 text-xs text-muted">
                {renderModuleBody ? (
                  renderModuleBody(module)
                ) : (
                  <p>Module content slot. Parent can pass charts/lists/content.</p>
                )}
              </div>
            </article>
          );
        })}

        {!atMax ? (
          <button
            type="button"
            aria-label="Add module"
            onClick={onAddModule}
            className="md:col-span-3 flex min-h-44 flex-col items-center justify-center gap-2 rounded-panel border border-dashed border-subtle bg-surface text-sm font-medium text-muted transition-colors hover:border-primary hover:text-primary"
          >
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-subtle">＋</span>
            Add module
          </button>
        ) : null}

        {orphanCols > 0 ? (
          <div
            aria-hidden="true"
            className={cn(
              'hidden rounded-panel border border-dashed border-subtle opacity-35 md:block',
              ORPHAN_SPAN_CLASS[orphanCols] ?? 'md:col-span-12',
            )}
          />
        ) : null}
      </div>

      <AlertDialog
        open={pendingDelete !== null}
        title={pendingDelete ? `Delete ${pendingDelete.label}?` : 'Delete module?'}
        description="This removes the module instance from this pane."
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPendingDelete(null);
          }
        }}
        onConfirm={() => {
          if (pendingDelete) {
            onDeleteModule(pendingDelete.id);
          }
        }}
        triggerRef={deleteTriggerRef}
        confirmLabel="Delete"
        cancelLabel="Cancel"
      />

      {atMax ? (
        <p className="mt-2 text-xs text-muted">Maximum module count reached ({maxModules}).</p>
      ) : null}

      <div className="mt-2 flex justify-end">
        <Button type="button" size="sm" onClick={onAddModule} disabled={atMax}>
          Add Module
        </Button>
      </div>
    </>
  );
};
