import { useRef } from 'react';
import { cn } from '../../lib/cn';
import type { TopLevelProjectTab, WorkPane } from './types';

interface TopNavTabsProps {
  activeTab: TopLevelProjectTab;
  onNavigateTab: (tab: TopLevelProjectTab) => void;
  pinnedPanes: WorkPane[];
  activePaneId: string | null;
  openedFromPinnedTab: boolean;
  onOpenPinnedPane: (paneId: string) => void;
  onUnpinPane: (paneId: string) => void;
}

const topLevelTabs: Array<{ id: TopLevelProjectTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'work', label: 'Work' },
  { id: 'tools', label: 'Tools' },
];

export const TopNavTabs = ({
  activeTab,
  onNavigateTab,
  pinnedPanes,
  activePaneId,
  openedFromPinnedTab,
  onOpenPinnedPane,
  onUnpinPane,
}: TopNavTabsProps) => {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleTabListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      return;
    }

    event.preventDefault();

    const currentIndex = topLevelTabs.findIndex((tab) => tab.id === activeTab);
    const lastIndex = topLevelTabs.length - 1;

    let nextIndex = currentIndex;

    if (event.key === 'ArrowRight') {
      nextIndex = currentIndex >= lastIndex ? 0 : currentIndex + 1;
    }

    if (event.key === 'ArrowLeft') {
      nextIndex = currentIndex <= 0 ? lastIndex : currentIndex - 1;
    }

    if (event.key === 'Home') {
      nextIndex = 0;
    }

    if (event.key === 'End') {
      nextIndex = lastIndex;
    }

    const nextTab = topLevelTabs[nextIndex];
    onNavigateTab(nextTab.id);

    window.setTimeout(() => {
      tabRefs.current[nextIndex]?.focus();
    }, 0);
  };

  return (
    <header className="rounded-panel border border-subtle bg-elevated p-4 shadow-soft">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="text-sm font-semibold text-muted">Project Space</p>
          <h1 className="heading-2 text-primary">Hub Project Space Wireframe</h1>
        </div>

        <div className="flex flex-col items-start gap-3 lg:items-end">
          <div
            role="tablist"
            aria-label="Project section tabs"
            className="flex flex-wrap gap-2"
            onKeyDown={handleTabListKeyDown}
          >
            {topLevelTabs.map((tab, index) => {
              const selected = activeTab === tab.id;

              return (
                <button
                  key={tab.id}
                  id={`project-tab-${tab.id}`}
                  ref={(node) => {
                    tabRefs.current[index] = node;
                  }}
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`project-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  type="button"
                  onClick={() => onNavigateTab(tab.id)}
                  className={cn(
                    'rounded-panel border border-subtle px-3 py-2 text-sm font-semibold transition-colors',
                    selected ? 'bg-accent text-on-primary' : 'bg-surface text-primary',
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="w-full lg:w-auto" aria-label="Pinned pane shortcuts">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Pinned Panes</p>
            {pinnedPanes.length === 0 ? (
              <p className="text-xs text-muted">No pinned panes yet.</p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {pinnedPanes.map((pane) => {
                  const selected = activeTab === 'work' && activePaneId === pane.id && openedFromPinnedTab;

                  return (
                    <li key={pane.id} className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onOpenPinnedPane(pane.id)}
                        className={cn(
                          'rounded-panel border border-subtle px-3 py-1.5 text-xs font-semibold',
                          selected ? 'bg-accent text-on-primary' : 'bg-surface text-primary',
                        )}
                        aria-label={`Open pinned pane ${pane.title}`}
                      >
                        {pane.title}
                      </button>
                      <button
                        type="button"
                        onClick={() => onUnpinPane(pane.id)}
                        className="rounded-panel border border-subtle px-2 py-1 text-xs font-semibold text-muted"
                        aria-label={`Unpin pane ${pane.title}`}
                      >
                        Unpin
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
