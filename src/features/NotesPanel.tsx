import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { useAuthz } from '../context/AuthzContext';
import { useProjects } from '../context/ProjectsContext';
import { listProjectNotes } from '../services/projectsService';
import type { HubProjectNote } from '../types/domain';

export const NotesPanel = () => {
  const { accessToken, signedIn } = useAuthz();
  const { projects } = useProjects();
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [notes, setNotes] = useState<HubProjectNote[]>([]);
  const [status, setStatus] = useState('Select a project to load notes.');

  const selectedProject = useMemo(() => {
    const effectiveProjectId = selectedProjectId || projects[0]?.id || '';
    return projects.find((project) => project.id === effectiveProjectId) || null;
  }, [projects, selectedProjectId]);

  useEffect(() => {
    if (!signedIn || !accessToken || !selectedProject) {
      return;
    }

    let cancelled = false;
    void (async () => {
      const result = await listProjectNotes(accessToken, selectedProject.id);
      if (cancelled) {
        return;
      }
      if (result.error || !result.data) {
        setNotes([]);
        setStatus(result.error || 'Unable to load notes from hub-api.');
        return;
      }

      setNotes(result.data);
      setStatus(result.data.length > 0 ? `Loaded ${String(result.data.length)} notes.` : 'No notes found for this project.');
    })();

    return () => {
      cancelled = true;
    };
  }, [accessToken, selectedProject, signedIn]);

  const statusMessage = !signedIn || !accessToken
    ? 'Sign in to load project notes.'
    : !selectedProject
      ? 'No project available for note listing.'
      : status;

  const rows = !signedIn || !accessToken || !selectedProject ? [] : notes;

  return (
    <Panel title="Notes (Hub)" description="Latest project notes from hub-api. Open any note in the project editor.">
      <p className="mb-3 text-sm text-muted" aria-live="polite">
        {statusMessage}
      </p>
      <div className="mb-3">
        <label htmlFor="hub-notes-project" className="text-sm font-semibold text-primary">
          Project
        </label>
        <select
          id="hub-notes-project"
          value={selectedProject?.id || ''}
          onChange={(event) => setSelectedProjectId(event.target.value)}
          className="mt-1 w-full rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
        >
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </div>
      <DataTable
        caption="Project notes"
        columns={[
          {
            id: 'title',
            header: 'Title',
            render: (note: HubProjectNote) =>
              selectedProject ? (
                <Link
                  to={`/projects/${selectedProject.id}/work?noteId=${encodeURIComponent(note.id)}`}
                  className="font-semibold text-primary underline"
                >
                  {note.title}
                </Link>
              ) : (
                note.title
              ),
          },
          { id: 'updatedAt', header: 'Updated', render: (note: HubProjectNote) => note.updatedAt },
        ]}
        rows={rows}
        rowKey={(note) => note.id}
      />
    </Panel>
  );
};
