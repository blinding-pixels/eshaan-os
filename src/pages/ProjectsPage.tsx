import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useProjects } from '../context/ProjectsContext';
import { useAuthz } from '../context/AuthzContext';
import { PageHeader } from '../components/layout/PageHeader';
import { createHubProject } from '../services/projectsService';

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

export const ProjectsPage = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { projects, loading, error, refreshProjects } = useProjects();
  const { accessToken, refreshSession } = useAuthz();

  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureText, setCaptureText] = useState('');
  const [captureDestination, setCaptureDestination] = useState<CaptureDestination>('reminder');
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);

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

    const targetProject = lastOpenedProject ?? projects[0] ?? null;
    if (!targetProject) {
      setCaptureError('Open or create a project first so this capture has somewhere to go.');
      return;
    }

    const intent = captureDestination === 'calendar' ? 'event' : captureDestination === 'tasks' ? 'project-task' : 'reminder';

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
        description="Project workspace index with quick-create and direct entry into Overview, Work, and Tools."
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
