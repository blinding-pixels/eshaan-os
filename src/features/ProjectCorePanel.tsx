import { useEffect, useMemo, useState } from 'react';
import { DataList } from '../components/layout/DataList';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { useAuthz } from '../context/AuthzContext';
import { useProjects } from '../context/ProjectsContext';
import { canAccessServiceExternalUi, serviceRegistry } from '../lib/serviceRegistry';
import { buildKeycloakLoginUrl } from '../services/authService';
import {
  createHubInvite,
  createHubProject,
  listHubAuditEvents,
  listHubInvites,
  listHubRecoveryJobs,
  listHubSnapshots,
  registerHubSnapshot,
  requestOwnerEdgeGrant,
  requestRevertWindow,
  requestSnapshotRestore,
} from '../services/projectsService';
import type {
  HubAuditEvent,
  HubInviteRecord,
  HubRecoveryJob,
  HubSnapshotRecord,
  ProjectMembership,
} from '../types/domain';

export const ProjectCorePanel = () => {
  const { sessionSummary, memberships, canGlobal, canProject, accessToken } = useAuthz();
  const { projects, refreshProjects } = useProjects();
  const redirectUri = typeof window === 'undefined' ? 'http://localhost:5173' : window.location.origin;
  const login = useMemo(() => buildKeycloakLoginUrl(redirectUri), [redirectUri]);
  const [projectId, setProjectId] = useState('project-alpha');
  const [projectName, setProjectName] = useState('Project Alpha');
  const [projectSummary, setProjectSummary] = useState('New owner-provisioned project.');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteProjectId, setInviteProjectId] = useState('');
  const [inviteRole, setInviteRole] = useState<ProjectMembership['role']>('editor');
  const [inviteRows, setInviteRows] = useState<HubInviteRecord[]>([]);
  const [auditEvents, setAuditEvents] = useState<HubAuditEvent[]>([]);
  const [snapshots, setSnapshots] = useState<HubSnapshotRecord[]>([]);
  const [recoveryJobs, setRecoveryJobs] = useState<HubRecoveryJob[]>([]);
  const [snapshotScope, setSnapshotScope] = useState<'global' | 'project'>('project');
  const [snapshotProjectId, setSnapshotProjectId] = useState('');
  const [snapshotStorageRef, setSnapshotStorageRef] = useState('');
  const [snapshotNote, setSnapshotNote] = useState('');
  const [restoreSnapshotId, setRestoreSnapshotId] = useState('');
  const [restoreProjectId, setRestoreProjectId] = useState('');
  const [revertProjectId, setRevertProjectId] = useState('');
  const [revertFromIso, setRevertFromIso] = useState('');
  const [revertToIso, setRevertToIso] = useState('');
  const [adminStatus, setAdminStatus] = useState('Idle');

  const ownerMode = sessionSummary.role === 'Owner';
  const selectedInviteProjectId = inviteProjectId || projects[0]?.id || '';
  const selectedSnapshotProjectId = snapshotProjectId || projects[0]?.id || '';
  const selectedRestoreProjectId = restoreProjectId || projects[0]?.id || '';
  const selectedRevertProjectId = revertProjectId || projects[0]?.id || '';

  useEffect(() => {
    if (!ownerMode || !accessToken) {
      return;
    }

    void (async () => {
      const [invites, audit, snapshotList, jobs] = await Promise.all([
        listHubInvites(accessToken),
        listHubAuditEvents(accessToken),
        listHubSnapshots(accessToken),
        listHubRecoveryJobs(accessToken),
      ]);
      if (invites.data) {
        setInviteRows(invites.data);
      }
      if (audit.data) {
        setAuditEvents(audit.data);
      }
      if (snapshotList.data) {
        setSnapshots(snapshotList.data);
      }
      if (jobs.data) {
        setRecoveryJobs(jobs.data);
      }
    })();
  }, [accessToken, ownerMode]);

  const refreshGovernance = async () => {
    if (!ownerMode || !accessToken) {
      return;
    }

    const [audit, snapshotList, jobs] = await Promise.all([
      listHubAuditEvents(accessToken),
      listHubSnapshots(accessToken),
      listHubRecoveryJobs(accessToken),
    ]);
    if (audit.data) {
      setAuditEvents(audit.data);
    }
    if (snapshotList.data) {
      setSnapshots(snapshotList.data);
    }
    if (jobs.data) {
      setRecoveryJobs(jobs.data);
    }
  };

  const onCreateProject = async () => {
    if (!ownerMode || !accessToken) {
      setAdminStatus('Owner session is required to create projects.');
      return;
    }

    const result = await createHubProject(accessToken, {
      id: projectId.trim(),
      name: projectName.trim(),
      summary: projectSummary.trim(),
    });

    if (result.error || !result.data) {
      setAdminStatus(result.error || 'Unable to create project.');
      return;
    }

    await refreshProjects();
    setInviteProjectId(result.data.id);
    setAdminStatus(`Project created and provisioned: ${result.data.id}`);
  };

  const onInvite = async () => {
    if (!ownerMode || !accessToken) {
      setAdminStatus('Owner session is required to invite collaborators.');
      return;
    }

    if (!selectedInviteProjectId) {
      setAdminStatus('Select a project before creating an invite.');
      return;
    }

    const result = await createHubInvite(accessToken, {
      email: inviteEmail.trim(),
      projectId: selectedInviteProjectId,
      membershipRole: inviteRole,
    });

    if (result.error || !result.data) {
      setAdminStatus(result.error || 'Unable to create invite.');
      return;
    }

    const invites = await listHubInvites(accessToken);
    if (invites.data) {
      setInviteRows(invites.data);
    }
    setAdminStatus(`Invite created for ${result.data.email}`);
    setInviteEmail('');
  };

  const onOpenOwnerService = async (serviceId: 'nextcloud' | 'openproject') => {
    if (!accessToken || !ownerMode) {
      setAdminStatus('Owner session is required for owner-only service access.');
      return;
    }

    const result = await requestOwnerEdgeGrant(accessToken, serviceId);
    if (result.error || !result.data) {
      setAdminStatus(result.error || `Unable to open ${serviceId}.`);
      return;
    }

    window.open(result.data.openUrl, '_blank', 'noopener,noreferrer');
    setAdminStatus(`Opened ${serviceId} via owner edge grant.`);
  };

  const onRegisterSnapshot = async () => {
    if (!accessToken || !ownerMode) {
      setAdminStatus('Owner session is required to register snapshots.');
      return;
    }
    if (!snapshotStorageRef.trim()) {
      setAdminStatus('Snapshot storage reference is required.');
      return;
    }

    const result = await registerHubSnapshot(accessToken, {
      scope: snapshotScope,
      projectId: snapshotScope === 'project' ? selectedSnapshotProjectId : undefined,
      storageRef: snapshotStorageRef.trim(),
      note: snapshotNote.trim() || undefined,
    });
    if (result.error || !result.data) {
      setAdminStatus(result.error || 'Unable to register snapshot.');
      return;
    }

    setSnapshotStorageRef('');
    setSnapshotNote('');
    setRestoreSnapshotId(result.data.id);
    setAdminStatus(`Snapshot registered: ${result.data.id}`);
    await refreshGovernance();
  };

  const onRestoreSnapshot = async () => {
    if (!accessToken || !ownerMode) {
      setAdminStatus('Owner session is required to restore snapshots.');
      return;
    }
    if (!restoreSnapshotId.trim()) {
      setAdminStatus('Select or enter snapshot id to restore.');
      return;
    }

    const result = await requestSnapshotRestore(accessToken, {
      snapshotId: restoreSnapshotId.trim(),
      projectId: selectedRestoreProjectId || undefined,
      reason: 'Owner-initiated recovery via hub panel.',
    });
    if (result.error || !result.data) {
      setAdminStatus(result.error || 'Snapshot restore request failed.');
      return;
    }

    setAdminStatus(`Snapshot restore job recorded: ${result.data.id} (${result.data.status})`);
    await refreshGovernance();
  };

  const onRevertWindow = async () => {
    if (!accessToken || !ownerMode) {
      setAdminStatus('Owner session is required to revert change windows.');
      return;
    }

    const result = await requestRevertWindow(accessToken, {
      projectId: selectedRevertProjectId || undefined,
      fromIso: revertFromIso.trim(),
      toIso: revertToIso.trim(),
      reason: 'Owner-requested revert window via hub panel.',
    });
    if (result.error || !result.data) {
      setAdminStatus(result.error || 'Revert window request failed.');
      return;
    }

    setAdminStatus(`Revert window job recorded: ${result.data.id} (${result.data.status})`);
    await refreshGovernance();
  };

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
              label: 'External UI gate (owner-only services)',
              value: canGlobal('services.external.view') ? 'allowed' : 'denied',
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
            render: (service) => {
              const isEdgeGatedService = service.id === 'nextcloud' || service.id === 'openproject';
              if (ownerMode && isEdgeGatedService && accessToken) {
                return (
                  <button
                    type="button"
                    onClick={() => onOpenOwnerService(service.id as 'nextcloud' | 'openproject')}
                    className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                  >
                    Open
                  </button>
                );
              }

              return canAccessServiceExternalUi(sessionSummary.role, service) ? (
                <a
                  href={service.appUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                >
                  Open
                </a>
              ) : (
                <span className="rounded-panel bg-muted-subtle px-2 py-1 text-xs font-semibold text-muted">
                  Hub-only
                </span>
              );
            },
          },
        ]}
        rows={serviceRegistry}
        rowKey={(service) => service.id}
      />

      <div className="mt-4 rounded-panel border border-border-muted bg-surface p-3">
        <h3 className="heading-4 text-primary">Owner Policy Actions</h3>
        <p className="mt-2 text-sm text-muted" aria-live="polite">
          {ownerMode ? adminStatus : 'Only owners can create projects and invite collaborators.'}
        </p>

        {ownerMode ? (
          <div className="mt-3 space-y-4">
            <div className="rounded-panel border border-border-muted bg-surface-elevated p-3">
              <h4 className="heading-4 text-primary">Create Project + Provision Services</h4>
              <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-3">
                <input
                  value={projectId}
                  onChange={(event) => setProjectId(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="project slug"
                />
                <input
                  value={projectName}
                  onChange={(event) => setProjectName(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="Project name"
                />
                <input
                  value={projectSummary}
                  onChange={(event) => setProjectSummary(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="Summary"
                />
              </div>
              <button
                type="button"
                onClick={onCreateProject}
                className="mt-3 rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
              >
                Create and Provision
              </button>
            </div>

            <div className="rounded-panel border border-border-muted bg-surface-elevated p-3">
              <h4 className="heading-4 text-primary">Invite Collaborator</h4>
              <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-3">
                <input
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="email@example.com"
                />
                <select
                  value={selectedInviteProjectId}
                  onChange={(event) => setInviteProjectId(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
                <select
                  value={inviteRole}
                  onChange={(event) => setInviteRole(event.target.value as ProjectMembership['role'])}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                >
                  <option value="viewer">viewer</option>
                  <option value="editor">editor</option>
                </select>
              </div>
              <button
                type="button"
                onClick={onInvite}
                className="mt-3 rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
              >
                Send Invite
              </button>
            </div>

            <DataTable
              caption="Pending and active invites"
              columns={[
                { id: 'email', header: 'Email', render: (invite: HubInviteRecord) => invite.email },
                { id: 'project', header: 'Project', render: (invite: HubInviteRecord) => invite.projectId },
                { id: 'role', header: 'Role', render: (invite: HubInviteRecord) => invite.membershipRole },
                { id: 'status', header: 'Status', render: (invite: HubInviteRecord) => invite.status },
              ]}
              rows={inviteRows}
              rowKey={(invite) => invite.id}
            />

            <div className="rounded-panel border border-border-muted bg-surface-elevated p-3">
              <h4 className="heading-4 text-primary">Owner Recovery Controls</h4>
              <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-4">
                <select
                  value={snapshotScope}
                  onChange={(event) => setSnapshotScope(event.target.value as 'global' | 'project')}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                >
                  <option value="project">project snapshot</option>
                  <option value="global">global snapshot</option>
                </select>
                <select
                  value={selectedSnapshotProjectId}
                  onChange={(event) => setSnapshotProjectId(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  disabled={snapshotScope !== 'project'}
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
                <input
                  value={snapshotStorageRef}
                  onChange={(event) => setSnapshotStorageRef(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="snapshot ref (s3://... or zfs id)"
                />
                <input
                  value={snapshotNote}
                  onChange={(event) => setSnapshotNote(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="snapshot note"
                />
              </div>
              <button
                type="button"
                onClick={onRegisterSnapshot}
                className="mt-3 rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
              >
                Register Snapshot
              </button>

              <div className="mt-4 grid grid-cols-1 gap-2 md:grid-cols-4">
                <input
                  value={restoreSnapshotId}
                  onChange={(event) => setRestoreSnapshotId(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="snapshot id"
                />
                <select
                  value={selectedRestoreProjectId}
                  onChange={(event) => setRestoreProjectId(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={onRestoreSnapshot}
                  className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
                >
                  Restore Snapshot
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-2 md:grid-cols-4">
                <select
                  value={selectedRevertProjectId}
                  onChange={(event) => setRevertProjectId(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
                <input
                  value={revertFromIso}
                  onChange={(event) => setRevertFromIso(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="from ISO (2026-02-23T10:00:00Z)"
                />
                <input
                  value={revertToIso}
                  onChange={(event) => setRevertToIso(event.target.value)}
                  className="rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="to ISO (2026-02-23T11:00:00Z)"
                />
                <button
                  type="button"
                  onClick={onRevertWindow}
                  className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
                >
                  Revert Window
                </button>
              </div>
            </div>

            <DataTable
              caption="Snapshot registry"
              columns={[
                { id: 'id', header: 'Snapshot', render: (snapshot: HubSnapshotRecord) => snapshot.id },
                { id: 'scope', header: 'Scope', render: (snapshot: HubSnapshotRecord) => snapshot.scope },
                {
                  id: 'project',
                  header: 'Project',
                  render: (snapshot: HubSnapshotRecord) => snapshot.projectId || 'global',
                },
                { id: 'ref', header: 'Storage Ref', render: (snapshot: HubSnapshotRecord) => snapshot.storageRef },
                { id: 'at', header: 'Created At', render: (snapshot: HubSnapshotRecord) => snapshot.createdAt },
              ]}
              rows={snapshots}
              rowKey={(snapshot) => snapshot.id}
            />

            <DataTable
              caption="Recovery jobs"
              columns={[
                { id: 'job', header: 'Job', render: (job: HubRecoveryJob) => job.id },
                { id: 'action', header: 'Action', render: (job: HubRecoveryJob) => job.action },
                { id: 'project', header: 'Project', render: (job: HubRecoveryJob) => job.projectId || 'global' },
                { id: 'status', header: 'Status', render: (job: HubRecoveryJob) => job.status },
                { id: 'created', header: 'Created', render: (job: HubRecoveryJob) => job.createdAt },
              ]}
              rows={recoveryJobs}
              rowKey={(job) => job.id}
            />

            <DataTable
              caption="Owner audit trail"
              columns={[
                { id: 'at', header: 'At', render: (event: HubAuditEvent) => event.createdAt },
                { id: 'actor', header: 'Actor', render: (event: HubAuditEvent) => event.actorEmail },
                { id: 'action', header: 'Action', render: (event: HubAuditEvent) => event.action },
                { id: 'project', header: 'Project', render: (event: HubAuditEvent) => event.projectId || 'global' },
                { id: 'target', header: 'Target', render: (event: HubAuditEvent) => event.targetId || '-' },
              ]}
              rows={auditEvents}
              rowKey={(event) => event.id}
            />
          </div>
        ) : null}
      </div>
    </Panel>
  );
};
