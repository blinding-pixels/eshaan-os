import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useProjects } from '../context/ProjectsContext';
import { useAuthz } from '../context/AuthzContext';
import { PageHeader } from '../components/layout/PageHeader';
import { createHubProject } from '../services/projectsService';
import { createPersonalTask, getHubHome, getRecordDetail, type HubRecordDetail } from '../services/hubContractApi';
import { subscribeHubLive } from '../services/hubLive';
import { buildEventDestinationHref, buildNotificationDestinationHref, buildTaskDestinationHref } from '../lib/hubRoutes';

const LAST_PROJECT_KEY = 'hub:last-opened-project-id';
const PENDING_CAPTURE_DRAFT_KEY = 'hub:pending-project-capture';

const safeGetLastProjectId = (): string => {
  if (typeof window === 'undefined') {
    return '';
  }
  try {
    return window.localStorage.getItem(LAST_PROJECT_KEY) || '';
  } catch {
    return '';
  }
};

type CaptureDestination = 'tasks' | 'reminder' | 'calendar';

const destinationLabel: Record<CaptureDestination, string> = {
  tasks: 'Tasks',
  reminder: 'Reminders',
  calendar: 'Calendar',
};

const captureDestinationFromIntent = (intent: string | null): CaptureDestination => {
  if (intent === 'event') {
    return 'calendar';
  }
  if (intent === 'project-task') {
    return 'tasks';
  }
  return 'reminder';
};

const formatDateTime = (iso: string): string => {
  const timestamp = Number(new Date(iso));
  if (!Number.isFinite(timestamp)) {
    return 'Unscheduled';
  }
  return new Date(timestamp).toLocaleString();
};

const taskScopeLabel = (task: { project_name: string | null; origin_kind: 'pane' | 'project' | 'personal' }): string => {
  if (task.origin_kind === 'personal') {
    return 'Hub';
  }
  return task.project_name || 'Project';
};

export const ProjectsPage = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { projects, loading, error, refreshProjects } = useProjects();
  const { accessToken, refreshSession, sessionSummary } = useAuthz();

  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureText, setCaptureText] = useState('');
  const [captureDestination, setCaptureDestination] = useState<CaptureDestination>('reminder');
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const [homeLoading, setHomeLoading] = useState(false);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [homeData, setHomeData] = useState<{
    tasks: Awaited<ReturnType<typeof getHubHome>>['tasks'];
    tasks_next_cursor: Awaited<ReturnType<typeof getHubHome>>['tasks_next_cursor'];
    events: Awaited<ReturnType<typeof getHubHome>>['events'];
    notifications: Awaited<ReturnType<typeof getHubHome>>['notifications'];
  }>({
    tasks: [],
    tasks_next_cursor: null,
    events: [],
    notifications: [],
  });
  const [selectedHubTask, setSelectedHubTask] = useState<HubRecordDetail | null>(null);
  const [selectedHubTaskLoading, setSelectedHubTaskLoading] = useState(false);
  const [selectedHubTaskError, setSelectedHubTaskError] = useState<string | null>(null);

  const selectedHubTaskId = searchParams.get('task_id');

  const lastOpenedProjectId = safeGetLastProjectId();
  const lastOpenedProject = useMemo(
    () => projects.find((project) => project.id === lastOpenedProjectId) || null,
    [lastOpenedProjectId, projects],
  );

  useEffect(() => {
    if (searchParams.get('capture') !== '1') {
      return;
    }

    const intent = searchParams.get('intent');
    setCaptureDestination(captureDestinationFromIntent(intent));
    setCaptureError(null);
    setCaptureOpen(true);

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('capture');
    nextParams.delete('intent');
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (!captureNotice) {
      return;
    }
    const timer = window.setTimeout(() => {
      setCaptureNotice(null);
    }, 2200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [captureNotice]);

  const refreshHome = useCallback(async () => {
    if (!accessToken) {
      setHomeData({ tasks: [], tasks_next_cursor: null, events: [], notifications: [] });
      setHomeError(null);
      setHomeLoading(false);
      return;
    }

    setHomeLoading(true);
    try {
      const next = await getHubHome(accessToken, {
        tasks_limit: 8,
        events_limit: 8,
        notifications_limit: 8,
        unread: true,
      });
      setHomeData(next);
      setHomeError(null);
    } catch (error) {
      setHomeError(error instanceof Error ? error.message : 'Failed to load Hub Home.');
    } finally {
      setHomeLoading(false);
    }
  }, [accessToken]);

  const refreshSelectedTask = useCallback(
    async (taskId: string | null) => {
      if (!accessToken || !taskId) {
        setSelectedHubTask(null);
        setSelectedHubTaskError(null);
        setSelectedHubTaskLoading(false);
        return;
      }

      setSelectedHubTaskLoading(true);
      try {
        const record = await getRecordDetail(accessToken, taskId);
        setSelectedHubTask(record);
        setSelectedHubTaskError(null);
      } catch (error) {
        setSelectedHubTask(null);
        setSelectedHubTaskError(error instanceof Error ? error.message : 'Failed to load task.');
      } finally {
        setSelectedHubTaskLoading(false);
      }
    },
    [accessToken],
  );

  useEffect(() => {
    void refreshHome();
  }, [refreshHome]);

  useEffect(() => {
    void refreshSelectedTask(selectedHubTaskId);
  }, [refreshSelectedTask, selectedHubTaskId]);

  useEffect(() => {
    if (!accessToken) {
      return;
    }
    return subscribeHubLive(accessToken, (message) => {
      if (message.type !== 'task.changed') {
        return;
      }
      void refreshHome();
      if (message.task.record_id === selectedHubTaskId) {
        void refreshSelectedTask(selectedHubTaskId);
      }
    });
  }, [accessToken, refreshHome, refreshSelectedTask, selectedHubTaskId]);

  const onCreateProject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!accessToken) {
      setCreateError('An authenticated session is required.');
      return;
    }

    const trimmed = name.trim();
    if (!trimmed) {
      setCreateError('Project name is required.');
      return;
    }

    setCreateError(null);
    setCreating(true);
    try {
      const created = await createHubProject(accessToken, {
        name: trimmed,
        summary: '',
      });

      if (created.error || !created.data) {
        setCreateError(created.error || 'Project creation failed.');
        return;
      }

      setName('');
      navigate(`/projects/${created.data.id}/overview`);
      void Promise.allSettled([refreshProjects(), refreshSession()]);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Project creation failed.');
    } finally {
      setCreating(false);
    }
  };

  const onOpenCapture = () => {
    setCaptureError(null);
    setCaptureOpen(true);
  };

  const onCloseCapture = useCallback(() => {
    setCaptureOpen(false);
    setCaptureError(null);
  }, []);

  const onCloseSelectedTask = useCallback(() => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('task_id');
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (!captureOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseCapture();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [captureOpen, onCloseCapture]);

  const onSaveCapture = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const trimmed = captureText.trim();
    if (!trimmed) {
      setCaptureError('Capture text is required.');
      return;
    }

    if (!accessToken) {
      setCaptureError('An authenticated session is required.');
      return;
    }

    const intent = captureDestination === 'calendar' ? 'event' : captureDestination === 'tasks' ? 'project-task' : 'reminder';

    if (captureDestination === 'tasks') {
      void (async () => {
        try {
          const created = await createPersonalTask(accessToken, { title: trimmed });
          await refreshHome();
          setCaptureNotice('Task added to Hub.');
          setCaptureText('');
          setCaptureError(null);
          setCaptureOpen(false);
          navigate(`/projects?task_id=${encodeURIComponent(created.task.record_id)}`);
        } catch (error) {
          setCaptureError(error instanceof Error ? error.message : 'Failed to create Hub task.');
        }
      })();
      return;
    }

    const targetProject = lastOpenedProject ?? projects[0] ?? null;
    if (!targetProject) {
      setCaptureError('Open or create a project first so this capture has somewhere to go.');
      return;
    }

    try {
      window.sessionStorage.setItem(
        PENDING_CAPTURE_DRAFT_KEY,
        JSON.stringify({
          intent,
          seedText: trimmed,
        }),
      );
      setCaptureNotice(`Capture sent to ${destinationLabel[captureDestination]}.`);
      setCaptureText('');
      setCaptureError(null);
      setCaptureOpen(false);
      navigate(`/projects/${targetProject.id}/work?capture=1&intent=${encodeURIComponent(intent)}`);
    } catch (error) {
      setCaptureError(error instanceof Error ? error.message : 'Failed to forward capture.');
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Hub Home"
        description="Your personal rollup across projects, plus direct entry into Overview, Work, and Tools."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenCapture}
              className="rounded-control border border-border-muted px-3 py-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              New Capture
            </button>
            {lastOpenedProject ? (
              <button
                type="button"
                onClick={() => navigate(`/projects/${lastOpenedProject.id}/work`)}
                className="rounded-control border border-border-muted px-3 py-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                Resume {lastOpenedProject.name}
              </button>
            ) : null}
          </div>
        }
      />

      {selectedHubTaskId ? (
        <section className="rounded-panel border border-subtle bg-elevated p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="heading-3 text-primary">Hub Task</h2>
              <p className="mt-1 text-sm text-muted">Personal tasks created from Hub stay in Hub and do not surface as standalone projects.</p>
            </div>
            <button
              type="button"
              onClick={onCloseSelectedTask}
              className="rounded-control border border-border-muted px-3 py-2 text-sm font-medium text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              Close
            </button>
          </div>

          {selectedHubTaskLoading ? <p className="mt-3 text-sm text-muted">Loading task...</p> : null}
          {selectedHubTaskError ? (
            <p className="mt-3 text-sm text-danger" role="alert">
              {selectedHubTaskError}
            </p>
          ) : null}
          {selectedHubTask ? (
            <div className="mt-3 rounded-panel border border-border-muted bg-surface p-3">
              <p className="text-base font-semibold text-text">{selectedHubTask.title}</p>
              <p className="mt-1 text-xs text-muted">
                {selectedHubTask.capabilities.task_state?.status || 'task'}
                {selectedHubTask.capabilities.task_state?.priority ? ` · ${selectedHubTask.capabilities.task_state.priority}` : ''}
                {selectedHubTask.origin_kind === 'personal' ? ' · Hub' : ''}
              </p>
              <p className="mt-3 text-sm text-muted">
                {selectedHubTask.comments.length > 0
                  ? `${selectedHubTask.comments.length} discussion comment(s)`
                  : 'No comments yet.'}
              </p>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="rounded-panel border border-subtle bg-elevated p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="heading-3 text-primary">Assigned to {sessionSummary.firstName || sessionSummary.name || 'you'}</h2>
            <p className="mt-1 text-sm text-muted">Hub filters project work to what is assigned to you or directly relevant to you.</p>
          </div>
          {homeLoading ? <span className="text-xs text-muted">Refreshing...</span> : null}
        </div>

        {homeError ? (
          <p className="mt-3 text-sm text-danger" role="alert">
            {homeError}
          </p>
        ) : null}

        <div className="mt-4 grid gap-3 lg:grid-cols-3">
          <section className="rounded-panel border border-border-muted bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-text">My Tasks</h3>
              <span className="text-xs text-muted">{homeData.tasks.length}</span>
            </div>
            {homeData.tasks.length === 0 ? (
              <p className="mt-3 text-sm text-muted">No assigned tasks yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {homeData.tasks.map((task) => (
                  <li key={task.record_id} className="rounded-panel border border-border-muted p-2">
                    <Link to={buildTaskDestinationHref(task)} className="block">
                      <span className="block text-sm font-medium text-text">{task.title}</span>
                      <span className="mt-1 block text-xs text-muted">
                        {taskScopeLabel(task)} · {task.task_state.status}
                        {task.task_state.priority ? ` · ${task.task_state.priority}` : ''}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-panel border border-border-muted bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-text">My Calendar</h3>
              <span className="text-xs text-muted">{homeData.events.length}</span>
            </div>
            {homeData.events.length === 0 ? (
              <p className="mt-3 text-sm text-muted">No upcoming assigned events.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {homeData.events.map((event) => (
                  <li key={event.record_id} className="rounded-panel border border-border-muted p-2">
                    <Link to={buildEventDestinationHref(event)} className="block">
                      <span className="block text-sm font-medium text-text">{event.title}</span>
                      <span className="mt-1 block text-xs text-muted">
                        {event.project_name || 'Project'} · {formatDateTime(event.event_state.start_dt)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-panel border border-border-muted bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-text">Unread Notifications</h3>
              <span className="text-xs text-muted">{homeData.notifications.length}</span>
            </div>
            {homeData.notifications.length === 0 ? (
              <p className="mt-3 text-sm text-muted">Nothing waiting on you.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {homeData.notifications.map((notification) => (
                  <li key={notification.notification_id} className="rounded-panel border border-border-muted p-2">
                    <Link
                      to={buildNotificationDestinationHref({
                        projectId: notification.project_id || null,
                        entityType: notification.entity_type,
                        entityId: notification.entity_id,
                        payload: notification.payload || {},
                        fallbackHref: notification.project_id ? `/projects/${encodeURIComponent(notification.project_id)}/work` : '/projects',
                      })}
                      className="block"
                    >
                      <span className="block text-sm font-medium capitalize text-text">{notification.reason.replace(/_/g, ' ')}</span>
                      <span className="mt-1 block text-xs text-muted">
                        {typeof notification.payload?.message === 'string' ? notification.payload.message : 'Project activity'}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </section>

      {captureNotice ? (
        <section className="rounded-panel border border-subtle bg-elevated p-4">
          <p className="text-sm text-text-secondary" role="status" aria-live="polite">
            {captureNotice}
          </p>
        </section>
      ) : null}

      <section id="quick-create" className="rounded-panel border border-subtle bg-elevated p-4">
        <h2 className="heading-3 text-primary">Create Project</h2>
        <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={onCreateProject}>
          <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm text-muted" htmlFor="create-project-name">
            Project name
            <input
              id="create-project-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="rounded-control border border-border-muted bg-surface px-3 py-2 text-sm text-text"
              placeholder="New project"
              disabled={creating}
              autoComplete="off"
            />
          </label>
          <button
            type="submit"
            disabled={creating}
            className="rounded-control bg-primary px-3 py-2 text-sm font-semibold text-on-primary disabled:cursor-not-allowed disabled:opacity-60"
          >
            {creating ? 'Creating...' : 'Create'}
          </button>
        </form>

        {createError ? (
          <p className="mt-2 text-sm text-danger" role="alert" aria-live="polite">
            {createError}
          </p>
        ) : null}
      </section>

      <section className="rounded-panel border border-subtle bg-elevated p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="heading-3 text-primary">Projects</h2>
          {loading ? <span className="text-xs text-muted">Loading...</span> : null}
        </div>

        {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}

        {!loading && projects.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No projects yet. Create one to begin.</p>
        ) : (
          <ul className="mt-3 grid gap-3 md:grid-cols-2" aria-label="Project list">
            {projects.map((project) => (
              <li key={project.id} className="rounded-panel border border-border-muted bg-surface p-3">
                <p className="text-sm font-bold text-text">{project.name}</p>
                <p className="mt-1 text-xs text-text-secondary">Role: {project.membershipRole}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link
                    to={`/projects/${project.id}/overview`}
                    className="rounded-control border border-border-muted px-3 py-1.5 text-sm font-medium text-primary"
                  >
                    Overview
                  </Link>
                  <Link
                    to={`/projects/${project.id}/work`}
                    className="rounded-control border border-border-muted px-3 py-1.5 text-sm font-medium text-primary"
                  >
                    Work
                  </Link>
                  <Link
                    to={`/projects/${project.id}/tools`}
                    className="rounded-control border border-border-muted px-3 py-1.5 text-sm font-medium text-primary"
                  >
                    Tools
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {captureOpen ? (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/45 p-4"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) {
              onCloseCapture();
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label="New capture"
            className="w-full max-w-xl rounded-panel border border-border-muted bg-surface-elevated p-4 shadow-soft"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="heading-3 text-primary">New Capture</h2>
              <button
                type="button"
                onClick={onCloseCapture}
                className="rounded-control border border-border-muted px-2 py-1 text-xs font-medium text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                Close
              </button>
            </div>

            <form className="mt-3 space-y-3" onSubmit={onSaveCapture}>
              <textarea
                value={captureText}
                onChange={(event) => setCaptureText(event.target.value)}
                placeholder="Write what you need to capture..."
                rows={7}
                className="w-full rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm text-text outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                autoFocus
              />

              <fieldset className="space-y-2">
                <legend className="text-xs font-medium uppercase tracking-wide text-muted">Destination</legend>
                <div className="flex flex-wrap gap-2">
                  {(['tasks', 'reminder', 'calendar'] as CaptureDestination[]).map((destination) => (
                    <button
                      key={destination}
                      type="button"
                      onClick={() => setCaptureDestination(destination)}
                      className="rounded-control border px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                      style={{
                        borderColor:
                          captureDestination === destination ? 'var(--color-primary)' : 'var(--color-border-muted)',
                        color: captureDestination === destination ? 'var(--color-text)' : 'var(--color-muted)',
                        background:
                          captureDestination === destination
                            ? 'color-mix(in srgb, var(--color-primary) 10%, transparent)'
                            : 'transparent',
                      }}
                    >
                      {destinationLabel[destination]}
                    </button>
                  ))}
                </div>
              </fieldset>

              {captureError ? (
                <p className="text-sm text-danger" role="alert" aria-live="polite">
                  {captureError}
                </p>
              ) : null}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onCloseCapture}
                  className="rounded-control border border-border-muted px-3 py-2 text-sm font-medium text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-control bg-primary px-3 py-2 text-sm font-semibold text-on-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  Save Capture
                </button>
              </div>
            </form>
          </section>
        </div>
      ) : null}
    </div>
  );
};
