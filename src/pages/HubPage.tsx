import { Stack } from '../components/layout/Stack';
import { Grid } from '../components/layout/Grid';
import { PageHeader } from '../components/layout/PageHeader';
import { SectionHeader } from '../components/layout/SectionHeader';
import { ActivityLogPanel } from '../features/ActivityLogPanel';
import { FilesPanel } from '../features/FilesPanel';
import { NotesPanel } from '../features/NotesPanel';
import { NotificationsPanel } from '../features/NotificationsPanel';
import { PersonalizedDashboardPanel } from '../features/PersonalizedDashboardPanel';
import { ProjectCorePanel } from '../features/ProjectCorePanel';
import { SmartWakePanel } from '../features/SmartWakePanel';
import { TasksPanel } from '../features/TasksPanel';

export const HubPage = () => (
  <div>
    <PageHeader
      title="Eshaan OS Control Plane"
      description="Accessible command center for auth, service wake control, tasks, notifications, notes, and files."
    />

    <Stack gap="lg">
      <SectionHeader
        title="Execution Phases"
        description="Phases 2 through 7 are rendered below with token-only UI and keyboard-safe interactions."
      />

      <Grid>
        <div className="md:col-span-2 lg:col-span-3">
          <PersonalizedDashboardPanel />
        </div>
        <ProjectCorePanel />
        <TasksPanel />
        <NotificationsPanel />
        <NotesPanel />
        <FilesPanel />
        <SmartWakePanel />
      </Grid>

      <ActivityLogPanel />
    </Stack>
  </div>
);
