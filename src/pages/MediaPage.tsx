import { Stack } from '../components/layout/Stack';
import { Grid } from '../components/layout/Grid';
import { PageHeader } from '../components/layout/PageHeader';
import { MediaFlowsPanel } from '../features/MediaFlowsPanel';

export const MediaPage = () => (
  <div>
    <PageHeader title="YouTube + Podcast Flows" description="From meeting ingestion to episode export and cleanup." />
    <Stack gap="lg">
      <Grid>
        <MediaFlowsPanel />
      </Grid>
    </Stack>
  </div>
);
