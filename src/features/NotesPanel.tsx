import { useEffect, useState } from 'react';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { useActivity } from '../context/ActivityContext';
import { useSmartWakeContext } from '../context/SmartWakeContext';
import { archiveNoteToNextcloud, createNote, listNotes } from '../services/hedgeDocService';
import type { HubNote } from '../types/domain';

export const NotesPanel = () => {
  const { addEvent } = useActivity();
  const { ensureReady, runWorkflow, touchService } = useSmartWakeContext();
  const [title, setTitle] = useState('Service Outage Retrospective');
  const [notes, setNotes] = useState<HubNote[]>([]);
  const [status, setStatus] = useState('Loading notes...');

  useEffect(() => {
    void (async () => {
      touchService('hedgedoc');
      const wakeError = await ensureReady('hedgedoc');
      if (wakeError) {
        setStatus(wakeError);
        return;
      }

      const result = await runWorkflow(listNotes);
      if (result.blockedReason || result.error || !result.data) {
        setStatus(result.blockedReason || result.error || 'Unable to load notes');
        return;
      }

      setNotes(result.data);
      setStatus('Notes loaded');
    })();
  }, [ensureReady, runWorkflow, touchService]);

  const onCreate = async () => {
    touchService('hedgedoc');
    const wakeError = await ensureReady('hedgedoc');
    if (wakeError) {
      setStatus(wakeError);
      return;
    }

    const result = await runWorkflow(() => createNote(title));
    if (result.blockedReason || result.error || !result.data) {
      setStatus(result.blockedReason || result.error || 'Unable to create note');
      return;
    }

    setNotes((existing) => [result.data as HubNote, ...existing]);
    setStatus('Workflow complete');
    addEvent({ category: 'note', message: `Created note ${title}` });
  };

  const onArchive = async (noteId: string) => {
    touchService('hedgedoc');
    const wakeError = await ensureReady('hedgedoc');
    if (wakeError) {
      setStatus(wakeError);
      return;
    }

    const result = await runWorkflow(() => archiveNoteToNextcloud(noteId));
    if (result.blockedReason || result.error) {
      setStatus(result.blockedReason || result.error || 'Archive failed');
      return;
    }

    setStatus('Workflow complete');
    addEvent({ category: 'note', message: `Archived note ${noteId} to Nextcloud` });
  };

  return (
    <Panel
      title="HedgeDoc Notes"
      description="Phase 7: note list/create, native editor links, and archive-to-Nextcloud automation."
    >
      <p className="mb-3 text-sm text-muted" aria-live="polite">
        {status}
      </p>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex min-w-72 flex-1 flex-col gap-1">
          <label className="text-sm font-semibold text-primary" htmlFor="note-title">
            New note title
          </label>
          <input
            id="note-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="rounded-panel border border-border-muted bg-surface px-3 py-2"
          />
        </div>
        <button
          type="button"
          onClick={onCreate}
          className="rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
        >
          Create Note
        </button>
      </div>

      <DataTable
        caption="HedgeDoc notes"
        columns={[
          { id: 'title', header: 'Title', render: (note: HubNote) => note.title },
          { id: 'updated', header: 'Updated', render: (note: HubNote) => note.updatedAt },
          {
            id: 'actions',
            header: 'Actions',
            render: (note: HubNote) => (
              <div className="flex flex-wrap gap-2">
                <a
                  href={note.url}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                >
                  Open in Native Editor
                </a>
                <button
                  type="button"
                  onClick={() => onArchive(note.id)}
                  className="rounded-panel bg-info-subtle px-2 py-1 text-xs font-semibold text-primary"
                >
                  Archive to Nextcloud
                </button>
              </div>
            ),
          },
        ]}
        rows={notes}
        rowKey={(note) => note.id}
      />
    </Panel>
  );
};
