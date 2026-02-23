import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { useActivity } from '../context/ActivityContext';
import type { ActivityEvent } from '../types/domain';

export const ActivityLogPanel = () => {
  const { events } = useActivity();

  return (
    <Panel title="Activity Log" description="Project-scoped events across auth, wake, files, notes, and automation workflows.">
      <DataTable
        caption="Activity feed"
        columns={[
          { id: 'time', header: 'Time', render: (event: ActivityEvent) => event.timestamp },
          { id: 'category', header: 'Category', render: (event: ActivityEvent) => event.category },
          { id: 'event', header: 'Event', render: (event: ActivityEvent) => event.message },
          {
            id: 'project',
            header: 'Project',
            render: (event: ActivityEvent) => event.projectId || 'global',
          },
        ]}
        rows={events}
        rowKey={(event) => event.id}
      />
    </Panel>
  );
};
