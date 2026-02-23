import { useMemo, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { ProjectShell } from '../components/layout/ProjectShell';
import { useActivity } from '../context/ActivityContext';
import { useAuthz } from '../context/AuthzContext';
import { mockProjects } from '../data/mockData';
import { projectTabs } from '../lib/policy';
import type { HubFile, HubNote } from '../types/domain';

type ProjectTabId = 'activity' | 'notes' | 'files' | 'automations';

export const ProjectPage = () => {
  const { projectId = '' } = useParams();
  const { events } = useActivity();
  const { canProject } = useAuthz();
  const project = mockProjects.find((entry) => entry.id === projectId);

  const visibleTabs = useMemo(
    () => (project ? projectTabs.filter((tab) => canProject(project.id, tab.capability)) : []),
    [canProject, project],
  );

  const [requestedTab, setRequestedTab] = useState<ProjectTabId>('activity');

  if (!project) {
    return <Navigate to="/projects" replace />;
  }

  if (visibleTabs.length === 0) {
    return <Navigate to="/projects" replace />;
  }

  const activeTab = visibleTabs.some((tab) => tab.id === requestedTab)
    ? requestedTab
    : visibleTabs[0].id;

  const scopedEvents = events.filter((event) => !event.projectId || event.projectId === project.id);

  return (
    <ProjectShell project={project}>
      <Panel title="Project Tabs" description="Capability-gated tabs based on project membership.">
        <div role="tablist" aria-label="Project sections" className="flex flex-wrap gap-2">
          {visibleTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setRequestedTab(tab.id)}
              className={
                activeTab === tab.id
                  ? 'rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary'
                  : 'rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary'
              }
            >
              {tab.label}
            </button>
          ))}
        </div>
      </Panel>

      {activeTab === 'activity' ? (
        <Panel title="Project Activity Feed" description="Unified feed filtered to project scope.">
          <DataTable
            caption="Project activity"
            columns={[
              { id: 'time', header: 'Time', render: (event) => event.timestamp },
              { id: 'category', header: 'Category', render: (event) => event.category },
              { id: 'message', header: 'Message', render: (event) => event.message },
            ]}
            rows={scopedEvents}
            rowKey={(event) => event.id}
          />
        </Panel>
      ) : null}

      {activeTab === 'notes' ? (
        <Panel title="Project Notes" description="Linked note assets in HedgeDoc.">
          <DataTable
            caption="Project notes"
            columns={[
              { id: 'title', header: 'Title', render: (note: HubNote) => note.title },
              { id: 'updated', header: 'Updated', render: (note: HubNote) => note.updatedAt },
              {
                id: 'open',
                header: 'Open',
                render: (note: HubNote) => (
                  <a href={note.url} target="_blank" rel="noreferrer" className="text-primary underline">
                    Open
                  </a>
                ),
              },
            ]}
            rows={project.notes}
            rowKey={(note) => note.id}
          />
        </Panel>
      ) : null}

      {activeTab === 'files' ? (
        <Panel title="Project Files" description="Linked file inventory from Nextcloud.">
          <DataTable
            caption="Project files"
            columns={[
              { id: 'name', header: 'File', render: (file: HubFile) => file.name },
              { id: 'updated', header: 'Updated', render: (file: HubFile) => file.updatedAt },
              { id: 'size', header: 'Size', render: (file: HubFile) => file.size },
            ]}
            rows={project.files}
            rowKey={(file) => file.id}
          />
        </Panel>
      ) : null}

      {activeTab === 'automations' ? (
        <Panel title="Automations" description="Workflows currently attached to this project.">
          <ul className="space-y-2">
            {project.automations.map((automation) => (
              <li key={automation} className="rounded-panel border border-border-muted bg-surface p-3 text-sm text-text">
                {automation}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </ProjectShell>
  );
};
