import { Stack } from '../components/layout/Stack';
import { PageHeader } from '../components/layout/PageHeader';
import { BlockingInputsPanel } from '../features/BlockingInputsPanel';

export const BlockingInputsPage = () => (
  <div>
    <PageHeader
      title="Blocking Inputs"
      description="Credentials and endpoints required to switch from mock mode to live mode."
    />
    <Stack gap="lg">
      <BlockingInputsPanel />
    </Stack>
  </div>
);
