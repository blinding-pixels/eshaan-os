import { Stack } from '../components/layout/Stack';
import { Grid } from '../components/layout/Grid';
import { PageHeader } from '../components/layout/PageHeader';
import { LessonsStudioPanel } from '../features/LessonsStudioPanel';

export const LessonsPage = () => (
  <div>
    <PageHeader title="Lessons Studio" description="Student management, communication, and invoicing workflow." />
    <Stack gap="lg">
      <Grid>
        <LessonsStudioPanel />
      </Grid>
    </Stack>
  </div>
);
