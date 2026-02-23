import { useMemo } from 'react';
import { DataList } from '../components/layout/DataList';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { useAuthz } from '../context/AuthzContext';
import { serviceRegistry } from '../lib/serviceRegistry';
import { buildKeycloakLoginUrl } from '../services/authService';
import type { ProjectMembership } from '../types/domain';

export const ProjectCorePanel = () => {
  const { sessionSummary, memberships, canGlobal, canProject } = useAuthz();
  const redirectUri = typeof window === 'undefined' ? 'http://localhost:5173' : window.location.origin;
  const login = useMemo(() => buildKeycloakLoginUrl(redirectUri), [redirectUri]);

  return (
    <Panel
      title="Auth + Project Core"
      description="Phase 2 baseline: identity model, membership table, policy gate helpers, route enforcement, and capability-tab gating."
    >
      <div className="mb-4 rounded-panel border border-border-muted bg-surface p-3">
        <h3 className="heading-4 text-primary">Keycloak Login</h3>
        {login.data ? (
          <a
            href={login.data}
            className="mt-2 inline-flex rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
          >
            Sign in with Keycloak
          </a>
        ) : (
          <p className="mt-2 text-sm text-danger">{login.blockedReason}</p>
        )}
      </div>

      <div className="mb-4 rounded-panel border border-border-muted bg-surface p-3">
        <h3 className="heading-4 text-primary">User Identity Model</h3>
        <div className="mt-2">
          <DataList
            items={[
              { label: 'User ID', value: sessionSummary.userId },
              { label: 'Display Name', value: sessionSummary.name },
              { label: 'Email', value: sessionSummary.email },
              { label: 'Role', value: sessionSummary.role },
            ]}
          />
        </div>
      </div>

      <div className="mb-4 rounded-panel border border-border-muted bg-surface p-3">
        <h3 className="heading-4 text-primary">Project Membership Table</h3>
        <div className="mt-2">
          <DataTable
            caption="Project membership table"
            columns={[
              { id: 'project', header: 'Project', render: (membership: ProjectMembership) => membership.projectId },
              { id: 'role', header: 'Role', render: (membership: ProjectMembership) => membership.role },
              {
                id: 'capabilities',
                header: 'Capabilities',
                render: (membership: ProjectMembership) => membership.capabilities.join(', '),
              },
            ]}
            rows={memberships}
            rowKey={(membership) => membership.id}
          />
        </div>
      </div>

      <div className="mb-4 rounded-panel border border-border-muted bg-surface p-3">
        <h3 className="heading-4 text-primary">Policy Gate Helpers</h3>
        <DataList
          items={[
            { label: 'Route gate (hub.view)', value: canGlobal('hub.view') ? 'allowed' : 'denied' },
            {
              label: 'Route gate (projects.view)',
              value: canGlobal('projects.view') ? 'allowed' : 'denied',
            },
            {
              label: 'Project gate (backend-pilot files tab)',
              value: canProject('backend-pilot', 'project.files.view') ? 'allowed' : 'denied',
            },
            {
              label: 'Project gate (lessons-studio files tab)',
              value: canProject('lessons-studio', 'project.files.view') ? 'allowed' : 'denied',
            },
          ]}
        />
      </div>

      <DataTable
        caption="Service registry"
        columns={[
          { id: 'service', header: 'Service', render: (service) => service.label },
          { id: 'purpose', header: 'Purpose', render: (service) => service.description },
          {
            id: 'link',
            header: 'Link',
            render: (service) => (
              <a
                href={service.appUrl}
                target="_blank"
                rel="noreferrer"
                className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
              >
                Open
              </a>
            ),
          },
        ]}
        rows={serviceRegistry}
        rowKey={(service) => service.id}
      />
    </Panel>
  );
};
