import { Stack } from '../components/layout/Stack';
import { Grid } from '../components/layout/Grid';
import { PageHeader } from '../components/layout/PageHeader';
import { DevWorkPanel } from '../features/DevWorkPanel';

export const DevPage = () => (
  <div>
    <PageHeader title="Dev Work" description="Research visibility and read-only GitHub pull request access." />
    <Stack gap="lg">
      <Grid>
        <DevWorkPanel />
      </Grid>
    </Stack>
  </div>
);
