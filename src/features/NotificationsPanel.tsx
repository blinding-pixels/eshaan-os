import { useState } from 'react';
import { Cluster } from '../components/layout/Cluster';
import { Panel } from '../components/layout/Panel';
import { Stack } from '../components/layout/Stack';
import { useActivity } from '../context/ActivityContext';
import { publishNtfyAlert, sendPostmarkEmail } from '../services/notificationService';

export const NotificationsPanel = () => {
  const { addEvent } = useActivity();
  const [email, setEmail] = useState('ops@example.com');
  const [subject, setSubject] = useState('Service health digest');
  const [body, setBody] = useState('All core services are healthy.');
  const [alertTitle, setAlertTitle] = useState('Infra Alert');
  const [alertBody, setAlertBody] = useState('CPU threshold crossed on Eshaan-OS droplet.');
  const [status, setStatus] = useState('Idle');

  const queueEmail = async () => {
    const result = await sendPostmarkEmail(email, subject, body);
    if (result.blockedReason || result.error) {
      setStatus(result.blockedReason || result.error || 'Unable to queue email.');
      return;
    }

    setStatus('Workflow complete');
    addEvent({
      category: 'notification',
      message: `Queued Postmark email to ${email}`,
    });
  };

  const sendAlert = async () => {
    const result = await publishNtfyAlert(alertTitle, alertBody);
    if (result.blockedReason || result.error) {
      setStatus(result.blockedReason || result.error || 'Unable to publish alert.');
      return;
    }

    setStatus('Workflow complete');
    addEvent({
      category: 'notification',
      message: `Published ntfy alert: ${alertTitle}`,
    });
  };

  return (
    <Panel
      title="Notifications"
      description="Phase 3: Postmark + ntfy integrations with event logging and accessible state updates."
    >
      <Stack gap="md">
        <p className="text-sm text-muted" aria-live="polite">
          {status}
        </p>

        <fieldset className="rounded-panel border border-border-muted p-3">
          <legend className="px-1 text-sm font-semibold text-primary">Postmark Email</legend>
          <Stack gap="sm">
            <label className="text-sm font-semibold text-primary" htmlFor="notify-email">
              Recipient
            </label>
            <input
              id="notify-email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="rounded-panel border border-border-muted bg-surface px-3 py-2"
            />
            <label className="text-sm font-semibold text-primary" htmlFor="notify-subject">
              Subject
            </label>
            <input
              id="notify-subject"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              className="rounded-panel border border-border-muted bg-surface px-3 py-2"
            />
            <label className="text-sm font-semibold text-primary" htmlFor="notify-body">
              Message
            </label>
            <textarea
              id="notify-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              className="rounded-panel border border-border-muted bg-surface px-3 py-2"
              rows={3}
            />
            <button
              type="button"
              onClick={queueEmail}
              className="inline-flex w-fit rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
            >
              Send Email
            </button>
          </Stack>
        </fieldset>

        <fieldset className="rounded-panel border border-border-muted p-3">
          <legend className="px-1 text-sm font-semibold text-primary">ntfy Alert</legend>
          <Cluster gap="sm" className="items-end">
            <div className="flex min-w-64 flex-1 flex-col gap-1">
              <label className="text-sm font-semibold text-primary" htmlFor="alert-title">
                Alert title
              </label>
              <input
                id="alert-title"
                value={alertTitle}
                onChange={(event) => setAlertTitle(event.target.value)}
                className="rounded-panel border border-border-muted bg-surface px-3 py-2"
              />
            </div>
            <div className="flex min-w-64 flex-1 flex-col gap-1">
              <label className="text-sm font-semibold text-primary" htmlFor="alert-body">
                Alert body
              </label>
              <input
                id="alert-body"
                value={alertBody}
                onChange={(event) => setAlertBody(event.target.value)}
                className="rounded-panel border border-border-muted bg-surface px-3 py-2"
              />
            </div>
            <button
              type="button"
              onClick={sendAlert}
              className="inline-flex rounded-panel bg-danger px-3 py-2 text-sm font-semibold text-on-primary"
            >
              Publish Alert
            </button>
          </Cluster>
        </fieldset>
      </Stack>
    </Panel>
  );
};
