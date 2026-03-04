import { useRef } from 'react';
import { cn } from '../../lib/cn';
import type { ClientReference, Collaborator, OverviewViewId } from './types';

interface OverviewViewProps {
  projectName: string;
  projectSummary: string;
  collaborators: Collaborator[];
  clients: ClientReference[];
  activeView: OverviewViewId;
  onSelectView: (viewId: OverviewViewId) => void;
}

const overviewViews: Array<{ id: OverviewViewId; label: string }> = [
  { id: 'timeline', label: 'Timeline' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'tasks', label: 'Tasks' },
];

const timelineRows = [
  { id: 'tm-1', date: 'Mar 1', actor: 'Ava Chen', text: 'Published sprint milestone update.' },
  { id: 'tm-2', date: 'Mar 2', actor: 'Current User', text: 'Created planning pane and pinned it for daily use.' },
  { id: 'tm-3', date: 'Mar 3', actor: 'Liam Johnson', text: 'Linked calendar event to task group.' },
];

const tasksRows = [
  { id: 'task-1', title: 'Review timeline with stakeholders', assignee: 'Current User', status: 'In Progress' },
  { id: 'task-2', title: 'Confirm client meeting agenda', assignee: 'Ava Chen', status: 'Todo' },
  { id: 'task-3', title: 'Share workspace summary', assignee: 'Mia Lee', status: 'Done' },
];

export const OverviewView = ({
  projectName,
  projectSummary,
  collaborators,
  clients,
  activeView,
  onSelectView,
}: OverviewViewProps) => {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleViewKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      return;
    }

    event.preventDefault();

    const currentIndex = overviewViews.findIndex((view) => view.id === activeView);
    const lastIndex = overviewViews.length - 1;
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

    onSelectView(overviewViews[nextIndex].id);

    window.setTimeout(() => {
      tabRefs.current[nextIndex]?.focus();
    }, 0);
  };

  return (
    <section id="project-panel-overview" role="tabpanel" aria-labelledby="project-tab-overview" className="space-y-4">
      <article className="rounded-panel border border-subtle bg-elevated p-4">
        <header className="space-y-2">
          <h2 className="heading-2 text-primary">{projectName}</h2>
          <p className="text-sm text-muted">{projectSummary}</p>
        </header>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <section aria-labelledby="project-collaborators">
            <h3 id="project-collaborators" className="text-sm font-semibold text-primary">
              Collaborators
            </h3>
            <ul className="mt-2 flex flex-wrap gap-2">
              {collaborators.map((member) => (
                <li key={member.id} className="rounded-panel border border-subtle bg-surface px-2 py-1 text-xs text-text">
                  {member.name} ({member.role})
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="project-clients">
            <h3 id="project-clients" className="text-sm font-semibold text-primary">
              Clients
            </h3>
            <ul className="mt-2 space-y-2">
              {clients.map((client) => (
                <li key={client.id} className="rounded-panel border border-subtle bg-surface px-3 py-2 text-xs text-text">
                  <p className="font-semibold text-primary">{client.name}</p>
                  <p className="text-muted">{client.contact}</p>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </article>

      <section className="rounded-panel border border-subtle bg-elevated p-4">
        <div role="tablist" aria-label="Overview sub-views" className="flex flex-wrap gap-2" onKeyDown={handleViewKeyDown}>
          {overviewViews.map((view, index) => {
            const selected = activeView === view.id;
            return (
              <button
                key={view.id}
                id={`overview-view-${view.id}`}
                ref={(node) => {
                  tabRefs.current[index] = node;
                }}
                role="tab"
                aria-selected={selected}
                aria-controls={`overview-panel-${view.id}`}
                tabIndex={selected ? 0 : -1}
                type="button"
                onClick={() => onSelectView(view.id)}
                className={cn(
                  'rounded-panel border border-subtle px-3 py-2 text-sm font-semibold',
                  selected ? 'bg-accent text-on-primary' : 'bg-surface text-primary',
                )}
              >
                {view.label}
              </button>
            );
          })}
        </div>

        {activeView === 'timeline' ? (
          <div id="overview-panel-timeline" role="tabpanel" aria-labelledby="overview-view-timeline" className="mt-4">
            <h3 className="text-sm font-semibold text-primary">Timeline (default)</h3>
            <ul className="mt-3 space-y-2">
              {timelineRows.map((item) => (
                <li key={item.id} className="rounded-panel border border-subtle bg-surface px-3 py-2">
                  <p className="text-xs text-muted">{item.date}</p>
                  <p className="text-sm text-text">
                    <span className="font-semibold text-primary">{item.actor}</span> {item.text}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {activeView === 'calendar' ? (
          <div id="overview-panel-calendar" role="tabpanel" aria-labelledby="overview-view-calendar" className="mt-4">
            <h3 className="text-sm font-semibold text-primary">Calendar Shell</h3>
            <p className="mt-1 text-xs text-muted">Project-wide overlap view with category and user filters (placeholder).</p>
            <div className="mt-3 grid grid-cols-7 gap-2">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
                <div key={day} className="rounded-panel border border-subtle bg-surface px-2 py-1 text-center text-xs font-semibold text-muted">
                  {day}
                </div>
              ))}
              {Array.from({ length: 14 }).map((_, index) => (
                <div key={`day-cell-${index + 1}`} className="min-h-16 rounded-panel border border-subtle bg-surface p-2 text-xs text-muted">
                  <p>Day {index + 1}</p>
                  {index % 4 === 0 ? <span className="mt-2 inline-block rounded-panel bg-warning-subtle px-2 py-1 text-xs text-text">Event chip</span> : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {activeView === 'tasks' ? (
          <div id="overview-panel-tasks" role="tabpanel" aria-labelledby="overview-view-tasks" className="mt-4">
            <h3 className="text-sm font-semibold text-primary">Task Shell</h3>
            <p className="mt-1 text-xs text-muted">Project-wide tasks with category and user filters (placeholder).</p>
            <ul className="mt-3 space-y-2">
              {tasksRows.map((task) => (
                <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 rounded-panel border border-subtle bg-surface px-3 py-2">
                  <div>
                    <p className="text-sm font-semibold text-text">{task.title}</p>
                    <p className="text-xs text-muted">Assignee: {task.assignee}</p>
                  </div>
                  <span className="rounded-panel border border-subtle bg-elevated px-2 py-1 text-xs font-semibold text-primary">
                    {task.status}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </section>
  );
};
