import { Link } from 'react-router-dom';
import { DataList } from '../components/layout/DataList';
import { Panel } from '../components/layout/Panel';
import { SectionHeader } from '../components/layout/SectionHeader';
import { Stack } from '../components/layout/Stack';
import { useAuthz } from '../context/AuthzContext';
import { useProjects } from '../context/ProjectsContext';
import { dashboardCardRegistry } from '../lib/dashboardCards';

export const PersonalizedDashboardPanel = () => {
  const { sessionSummary } = useAuthz();
  const { projects } = useProjects();

  const accessibleProjectIds = sessionSummary.projectMemberships.map((membership) => membership.projectId);

  const visibleCards = dashboardCardRegistry.filter((card) => {
    const hasGlobalAccess = card.requiredGlobalCapabilities.every((capability) =>
      sessionSummary.globalCapabilities.includes(capability),
    );

    if (!hasGlobalAccess) {
      return false;
    }

    if (!card.requiredProjectCapability || !card.projectScopeRequired) {
      return true;
    }

    const requiredProjectCapability = card.requiredProjectCapability;
    return accessibleProjectIds.some((projectId) =>
      (sessionSummary.projectCapabilities[projectId] ?? []).includes(requiredProjectCapability),
    );
  });

  const accessibleProjects = projects.filter((project) => accessibleProjectIds.includes(project.id));

  return (
    <Panel
      title="Personalized Dashboard"
      description="Capability-filtered dashboard cards and project visibility derived from the session summary object."
    >
      <Stack gap="md">
        <SectionHeader
          title="My Session"
          description="Authoritative session summary used for cards, projects, tabs, and actions."
        />

        <DataList
          items={[
            { label: 'User ID', value: sessionSummary.userId },
            { label: 'Name', value: sessionSummary.name },
            { label: 'Email', value: sessionSummary.email },
            { label: 'Role', value: sessionSummary.role },
            {
              label: 'Global Capabilities',
              value: sessionSummary.globalCapabilities.join(', '),
            },
          ]}
        />

        <div className="rounded-panel border border-border-muted bg-surface p-3">
          <h3 className="heading-4 text-primary">Accessible Projects</h3>
          <ul className="mt-2 space-y-2">
            {accessibleProjects.map((project) => (
              <li key={project.id} className="flex items-center justify-between gap-2 rounded-panel border border-border-muted p-2">
                <span className="text-sm text-text">
                  {project.name} <span className="text-muted">({project.membershipRole})</span>
                </span>
                <Link to={`/projects/${project.id}`} className="text-sm font-semibold text-primary underline">
                  Open
                </Link>
              </li>
            ))}
          </ul>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {visibleCards.map((card) => (
            <Panel key={card.id} title={card.title} description={card.description} headingLevel={3}>
              <Link to={card.target} className="text-sm font-semibold text-primary underline">
                Open card destination
              </Link>
            </Panel>
          ))}
        </div>
      </Stack>
    </Panel>
  );
};
