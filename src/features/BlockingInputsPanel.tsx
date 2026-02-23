import { Panel } from '../components/layout/Panel';
import { getBlockingInputs } from '../lib/blockingInputs';

export const BlockingInputsPanel = () => {
  const blockingInputs = getBlockingInputs();

  return (
    <Panel
      title="BLOCKING INPUTS REQUIRED"
      description="Missing credentials and endpoints required for live integrations."
    >
      {blockingInputs.length === 0 ? (
        <p className="text-sm text-muted">
          No blocking inputs while running in mock mode. Set VITE_USE_MOCKS=false for live checks.
        </p>
      ) : (
        <ul className="space-y-2">
          {blockingInputs.map((input) => (
            <li key={input.key} className="rounded-panel border border-border-muted bg-surface p-3">
              <p className="text-sm font-semibold text-primary">{input.key}</p>
              <p className="text-sm text-muted">{input.reason}</p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
};
