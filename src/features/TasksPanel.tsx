import { useEffect, useRef, useState } from 'react';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { AccessibleDialog } from '../components/ui/AccessibleDialog';
import { useActivity } from '../context/ActivityContext';
import { useSmartWakeContext } from '../context/SmartWakeContext';
import { listTasks, markTaskDone } from '../services/openProjectService';
import type { TaskItem } from '../types/domain';

const categorizeTasks = (tasks: TaskItem[]) => {
  const now = new Date();
  const soonCutoff = new Date(now);
  soonCutoff.setDate(now.getDate() + 3);

  return {
    today: tasks.filter((task) => {
      const due = new Date(task.dueAt);
      return due.toDateString() === now.toDateString();
    }),
    soon: tasks.filter((task) => {
      const due = new Date(task.dueAt);
      return due > now && due <= soonCutoff;
    }),
    overdue: tasks.filter((task) => {
      const due = new Date(task.dueAt);
      return due < now;
    }),
  };
};

export const TasksPanel = () => {
  const { addEvent } = useActivity();
  const { ensureReady, runWorkflow, touchService } = useSmartWakeContext();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [status, setStatus] = useState('Loading tasks...');
  const [selectedTask, setSelectedTask] = useState<TaskItem | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    void (async () => {
      touchService('openproject');
      const wakeError = await ensureReady('openproject');
      if (wakeError) {
        setStatus(wakeError);
        return;
      }

      const result = await runWorkflow(listTasks);
      if (result.blockedReason || result.error || !result.data) {
        setStatus(result.blockedReason || result.error || 'Task fetch failed');
        return;
      }

      setTasks(result.data);
      setStatus('Tasks loaded');
    })();
  }, [ensureReady, runWorkflow, touchService]);

  const groups = categorizeTasks(tasks);
  const taskSections: Array<{ label: string; items: TaskItem[] }> = [
    { label: 'Due Today', items: groups.today },
    { label: 'Due Soon', items: groups.soon },
    { label: 'Overdue', items: groups.overdue },
  ];

  const openQuickActions = (task: TaskItem) => {
    setSelectedTask(task);
    setDialogOpen(true);
  };

  const closeDialog = () => {
    setDialogOpen(false);
  };

  const doMarkDone = async () => {
    if (!selectedTask) {
      return;
    }

    touchService('openproject');
    const wakeError = await ensureReady('openproject');
    if (wakeError) {
      setStatus(wakeError);
      return;
    }

    const result = await runWorkflow(() => markTaskDone(selectedTask.id));
    if (result.blockedReason || result.error) {
      setStatus(result.blockedReason || result.error || 'Unable to mark task done');
      return;
    }

    setTasks((existing) =>
      existing.map((task) =>
        task.id === selectedTask.id ? { ...task, state: 'done' } : task,
      ),
    );
    setStatus('Workflow complete');
    addEvent({ category: 'task', message: `Marked task done: ${selectedTask.title}` });
    closeDialog();
  };

  return (
    <Panel
      title="OpenProject Tasks"
      description="Phase 5: due-today/soon/overdue segmentation, quick actions, and deep-link handoff."
    >
      <p className="mb-3 text-sm text-muted" aria-live="polite">
        {status}
      </p>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        {taskSections.map((section) => (
          <section
            key={section.label}
            className="rounded-panel border border-border-muted bg-surface p-3"
          >
            <h3 className="heading-4 text-primary">{section.label}</h3>
            <DataTable
              caption={`${section.label} tasks`}
              columns={[
                { id: 'title', header: 'Task', render: (task: TaskItem) => task.title },
                {
                  id: 'action',
                  header: 'Actions',
                  render: (task: TaskItem) => (
                    <button
                      type="button"
                      ref={task.id === selectedTask?.id ? triggerRef : undefined}
                      onClick={() => openQuickActions(task)}
                      className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                    >
                      Quick actions
                    </button>
                  ),
                },
              ]}
              rows={section.items}
              rowKey={(task) => task.id}
            />
          </section>
        ))}
      </div>

      <AccessibleDialog
        open={dialogOpen}
        title="Task Quick Actions"
        description="Mark done directly, or deep-link for comment and reassignment."
        onClose={closeDialog}
        triggerRef={triggerRef}
      >
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={doMarkDone}
            className="rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
          >
            Mark done
          </button>
          <a
            href="https://projects.eshaansood.org"
            target="_blank"
            rel="noreferrer"
            className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
          >
            Comment in OpenProject
          </a>
          <a
            href="https://projects.eshaansood.org"
            target="_blank"
            rel="noreferrer"
            className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
          >
            Reassign in OpenProject
          </a>
        </div>
      </AccessibleDialog>
    </Panel>
  );
};
