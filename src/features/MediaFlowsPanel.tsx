import { useState } from 'react';
import { Panel } from '../components/layout/Panel';
import { useActivity } from '../context/ActivityContext';
import {
  buildAiSummary,
  deleteEpisodeBundle,
  exportEpisodeBundle,
  ingestMeeting,
} from '../services/mediaWorkflowService';

export const MediaFlowsPanel = () => {
  const { addEvent } = useActivity();
  const [meetingUrl, setMeetingUrl] = useState('https://meet.example.com/session-128');
  const [summary, setSummary] = useState('');
  const [status, setStatus] = useState('Idle');
  const [guestStage, setGuestStage] = useState('research');

  const onIngest = async () => {
    const ingest = await ingestMeeting(meetingUrl);
    if (ingest.blockedReason || ingest.error || !ingest.data) {
      setStatus(ingest.blockedReason || ingest.error || 'Ingest failed');
      return;
    }

    const summaryResult = await buildAiSummary(ingest.data.jobId);
    if (summaryResult.error || !summaryResult.data) {
      setStatus(summaryResult.error || 'Summary failed');
      return;
    }

    setSummary(summaryResult.data.summary);
    setStatus('Workflow complete');
    addEvent({ category: 'media', message: `Meeting ingest complete: ${ingest.data.jobId}` });
  };

  const onExport = async () => {
    const result = await exportEpisodeBundle();
    if (result.error) {
      setStatus(result.error);
      return;
    }
    setStatus('Workflow complete');
    addEvent({ category: 'media', message: 'Episode bundle exported.' });
  };

  const onDelete = async () => {
    const result = await deleteEpisodeBundle();
    if (result.error) {
      setStatus(result.error);
      return;
    }
    setStatus('Workflow complete');
    addEvent({ category: 'media', message: 'Episode bundle deleted.' });
  };

  return (
    <Panel
      title="YouTube + Podcast Flows"
      description="Phase 9: meeting ingest, AI summary, task suggestions, guest tracking, and bundle export/delete."
    >
      <p className="mb-3 text-sm text-muted" aria-live="polite">
        {status}
      </p>

      <div className="mb-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-panel border border-border-muted bg-surface p-3">
          <label className="text-sm font-semibold text-primary" htmlFor="meeting-url">
            Meeting recording URL
          </label>
          <input
            id="meeting-url"
            value={meetingUrl}
            onChange={(event) => setMeetingUrl(event.target.value)}
            className="mt-1 w-full rounded-panel border border-border-muted bg-surface px-3 py-2"
          />
          <button
            type="button"
            onClick={onIngest}
            className="mt-3 rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
          >
            Ingest + Summarize
          </button>
        </div>

        <div className="rounded-panel border border-border-muted bg-surface p-3">
          <h3 className="heading-4 text-primary">Guest Pipeline</h3>
          <label className="mt-2 block text-sm font-semibold text-primary" htmlFor="guest-stage">
            Current Stage
          </label>
          <select
            id="guest-stage"
            value={guestStage}
            onChange={(event) => setGuestStage(event.target.value)}
            className="mt-1 w-full rounded-panel border border-border-muted bg-surface px-3 py-2"
          >
            <option value="research">Research</option>
            <option value="outreach">Outreach</option>
            <option value="booked">Booked</option>
            <option value="recorded">Recorded</option>
          </select>
          <p className="mt-2 text-sm text-muted">Task suggestions: prep brief, guest doc, and promo snippets.</p>
        </div>
      </div>

      {summary ? (
        <div className="mb-4 rounded-panel border border-border-muted bg-info-subtle p-3">
          <h3 className="heading-4 text-primary">AI Summary</h3>
          <p className="mt-2 text-sm text-text">{summary}</p>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onExport}
          className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
        >
          Export Episode Bundle
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="rounded-panel bg-danger px-3 py-2 text-sm font-semibold text-on-primary"
        >
          Delete Episode Bundle
        </button>
      </div>
    </Panel>
  );
};
