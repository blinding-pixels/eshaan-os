import { FormEvent, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Stack } from '../components/layout/Stack';
import { PageHeader } from '../components/layout/PageHeader';
import { useProjects } from '../context/ProjectsContext';
import { useAuthz } from '../context/AuthzContext';
import { createHubProject } from '../services/projectsService';

const LAST_PROJECT_KEY = 'hub:last-opened-project-id';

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

export const ProjectsPage = () => {
  const { projects, loading, error, refreshProjects } = useProjects();
  const { accessToken } = useAuthz();
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const lastOpenedProjectId = safeGetLastProjectId();

  const lastOpenedProject = useMemo(
    () => projects.find((project) => project.id === lastOpenedProjectId) || null,
    [lastOpenedProjectId, projects],
  );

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
      await refreshProjects();
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Project creation failed.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Projects"
        description="Contract-aligned project index and entrypoint for Overview, Work, and Tools surfaces."
      />

      <Stack gap="lg">
        <section className="rounded-panel border border-subtle bg-elevated p-4">
          <h2 className="heading-3 text-primary">Create Project</h2>
          <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={onCreateProject}>
            <label className="flex min-w-64 flex-col gap-1 text-sm text-muted" htmlFor="create-project-name">
              Project name
              <input
                id="create-project-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm text-text"
                placeholder="New project"
                disabled={creating}
              />
            </label>
            <button
              type="submit"
              disabled={creating}
              className="rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary disabled:cursor-not-allowed disabled:opacity-60"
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
          <h2 className="heading-3 text-primary">Projects</h2>
          {loading ? <p className="mt-2 text-sm text-muted">Loading projects...</p> : null}
          {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}

          {lastOpenedProject ? (
            <p className="mt-2 text-sm text-muted">
              Last opened:{' '}
              <Link to={`/projects/${lastOpenedProject.id}/work`} className="font-semibold text-primary underline">
                {lastOpenedProject.name}
              </Link>
            </p>
          ) : null}

          <ul className="mt-3 space-y-2" aria-label="Project list">
            {projects.map((project) => (
              <li key={project.id} className="rounded-panel border border-border-muted p-3">
                <p className="font-semibold text-primary">{project.name}</p>
                <p className="mt-1 text-xs text-muted">Role: {project.membershipRole}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Link
                    to={`/projects/${project.id}/overview`}
                    className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
                  >
                    Overview
                  </Link>
                  <Link
                    to={`/projects/${project.id}/work`}
                    className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
                  >
                    Work
                  </Link>
                  <Link
                    to={`/projects/${project.id}/tools`}
                    className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
                  >
                    Tools
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </Stack>
    </div>
  );
};
