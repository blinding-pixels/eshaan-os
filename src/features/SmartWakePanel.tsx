import { Panel } from '../components/layout/Panel';
import { Stack } from '../components/layout/Stack';
import { Cluster } from '../components/layout/Cluster';
import { useActivity } from '../context/ActivityContext';
import { useAuthz } from '../context/AuthzContext';
import { useSmartWake } from '../hooks/useSmartWake';
import { canAccessServiceExternalUi } from '../lib/serviceRegistry';

const stateBadge: Record<string, string> = {
  sleeping: 'bg-muted-subtle text-primary',
  starting: 'bg-info-subtle text-primary',
  stopping: 'bg-info-subtle text-primary',
  ready: 'bg-success-subtle text-primary',
  error: 'bg-danger-subtle text-danger',
};

export const SmartWakePanel = () => {
  const { addEvent } = useActivity();
  const { sessionSummary } = useAuthz();
  const { cards, wake, sleep, announcement, inactivityWindowMs, workflowInProgress, uploadInProgress } =
    useSmartWake();

  const onWake = async (serviceId: Parameters<typeof wake>[0], label: string) => {
    const error = await wake(serviceId);
    if (error) {
      addEvent({ category: 'wake', message: `${label} wake failed: ${error}` });
      return;
    }

    addEvent({ category: 'wake', message: `${label} transitioned to ready.` });
  };

  const onSleep = async (serviceId: Parameters<typeof sleep>[0], label: string) => {
    const error = await sleep(serviceId);
    if (error) {
      addEvent({ category: 'wake', message: `${label} sleep failed: ${error}` });
      return;
    }

    addEvent({ category: 'wake', message: `${label} transitioned to sleeping.` });
  };

  return (
    <Panel
      title="Smart Wake"
      description="Phase 4: wake + sleep workflows, health polling, status cards, and inactivity-based auto-sleep policy."
    >
      <Stack gap="md">
        <p className="text-sm text-muted" aria-live="polite">
          {announcement || 'Service status idle'}
        </p>
        <p className="text-sm text-muted">
          Inactivity window: {Math.floor(inactivityWindowMs / 60000)} minutes. Active workflow:{' '}
          {workflowInProgress ? 'yes' : 'no'}. Upload in progress: {uploadInProgress ? 'yes' : 'no'}.
        </p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {cards.map((card) => (
            <article key={card.id} className="rounded-panel border border-border-muted bg-surface p-3">
              <Stack gap="sm">
                <Cluster className="justify-between" gap="sm">
                  <h3 className="heading-4 text-primary">{card.label}</h3>
                  <span className={`rounded-panel px-2 py-1 text-xs font-semibold ${stateBadge[card.state]}`}>
                    {card.state}
                  </span>
                </Cluster>
                <p className="text-sm text-muted">{card.description}</p>
                <Cluster gap="sm">
                  <button
                    type="button"
                    onClick={() => onWake(card.id, card.label)}
                    className="rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
                  >
                    Start service
                  </button>
                  <button
                    type="button"
                    onClick={() => onSleep(card.id, card.label)}
                    className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
                  >
                    Sleep service
                  </button>
                  {canAccessServiceExternalUi(sessionSummary.role, card) ? (
                    <a
                      href={card.appUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
                    >
                      Open service
                    </a>
                  ) : (
                    <span className="rounded-panel bg-muted-subtle px-3 py-2 text-sm font-semibold text-muted">
                      Hub-only access
                    </span>
                  )}
                </Cluster>
              </Stack>
            </article>
          ))}
        </div>
      </Stack>
    </Panel>
  );
};
