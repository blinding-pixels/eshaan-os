import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { LiveRegion } from '../components/ui/LiveRegion';
import { ProjectShell } from '../components/layout/ProjectShell';
import { useActivity } from '../context/ActivityContext';
import { useAuthz } from '../context/AuthzContext';
import { useProjects } from '../context/ProjectsContext';
import { EditorShell, type NoteConnectionStatus, type NoteSaveStatus } from '../features/notes/EditorShell';
import {
  CollaborativeLexicalEditor,
  type CollabConnectionStatus,
  type NoteCollaborationSession,
} from '../features/notes/CollaborativeLexicalEditor';
import { emptyLexicalState, lexicalStateToPlainText, normalizeLexicalState } from '../features/notes/lexicalState';
import { useLiveRegion } from '../hooks/useLiveRegion';
import { env } from '../lib/env';
import { projectTabs } from '../lib/policy';
import { serviceRegistry } from '../lib/serviceRegistry';
import {
  acknowledgeProjectNoteRevision,
  createProjectNote as createProjectNoteRequest,
  createProjectNoteCollaborationSession,
  createProjectNoteSnapshot,
  listProjectNotes as listProjectNotesRequest,
  notifyProjectNoteUpdated,
  updateProjectNote as updateProjectNoteRequest,
} from '../services/projectsService';
import type { HubProjectNote } from '../types/domain';

type ProjectTabId = 'activity' | 'notes' | 'files' | 'automations';

const noteFingerprint = (title: string, plainText: string): string => `${title.trim()}::${plainText.trim()}`;

const hashNoteContent = async (
  title: string,
  lexicalState: Record<string, unknown>,
  plainText: string,
): Promise<string> => {
  const source = JSON.stringify({
    title: title.trim(),
    lexicalState,
    plainText: plainText.trim(),
  });

  if (typeof window !== 'undefined' && window.crypto?.subtle) {
    const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
    return Array.from(new Uint8Array(digest))
      .map((part) => part.toString(16).padStart(2, '0'))
      .join('');
  }

  return `fallback-${String(source.length)}-${String(plainText.length)}`;
};

export const ProjectPage = () => {
  const { projectId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const { events } = useActivity();
  const { canProject, accessToken, sessionSummary } = useAuthz();
  const { projects, loading, error } = useProjects();
  const { announcement, announce } = useLiveRegion();
  const project = projects.find((entry) => entry.id === projectId);

  const visibleTabs = useMemo(
    () => (project ? projectTabs.filter((tab) => canProject(project.id, tab.capability)) : []),
    [canProject, project],
  );

  const [requestedTab, setRequestedTab] = useState<ProjectTabId>('activity');
  const [notes, setNotes] = useState<HubProjectNote[]>([]);
  const [noteStatus, setNoteStatus] = useState('Idle');
  const [selectedNoteId, setSelectedNoteId] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteLexicalState, setNoteLexicalState] = useState<Record<string, unknown>>(emptyLexicalState());
  const [notePlainText, setNotePlainText] = useState('');
  const [saveStatus, setSaveStatus] = useState<NoteSaveStatus>('idle');
  const [notifyPending, setNotifyPending] = useState(false);
  const [editorsActive, setEditorsActive] = useState(1);
  const [activeEditorNames, setActiveEditorNames] = useState<string[]>([]);
  const [collaborationSession, setCollaborationSession] = useState<NoteCollaborationSession | null>(null);
  const [transportStatus, setTransportStatus] = useState<CollabConnectionStatus>('connecting');
  const [connectionError, setConnectionError] = useState('');
  const [editorLocked, setEditorLocked] = useState(false);

  const reconnectTimerRef = useRef<number | null>(null);
  const lastSavedFingerprintRef = useRef('');
  const deepLinkedNoteRef = useRef('');

  const activeTab = visibleTabs.some((tab) => tab.id === requestedTab) ? requestedTab : visibleTabs[0]?.id;
  const requestedNoteId = (searchParams.get('noteId') || '').trim();
  const n8nService = serviceRegistry.find((service) => service.id === 'n8n');

  const membershipRole = sessionSummary.projectMemberships.find(
    (membership) => membership.projectId === project?.id,
  )?.membershipRole;

  const canEditNotes =
    sessionSummary.role === 'Owner' || membershipRole === 'owner' || membershipRole === 'editor';

  const selectedNote = notes.find((note) => note.id === selectedNoteId) || null;

  const connectionStatus: NoteConnectionStatus = editorLocked
    ? 'locked'
    : transportStatus === 'connected'
      ? 'connected'
      : transportStatus === 'connecting'
        ? 'connecting'
        : 'disconnected';

  const connectionDetail = connectionError
    ? connectionError
    : connectionStatus === 'locked'
      ? 'Connection timeout exceeded. Reload this note to continue editing.'
      : connectionStatus === 'connected'
        ? 'Connected to collaborative room.'
        : connectionStatus === 'connecting'
          ? 'Connecting collaborative room...'
          : 'Reconnecting... edits pending.';

  const readOnly =
    !accessToken ||
    !canEditNotes ||
    editorLocked ||
    (selectedNote !== null && collaborationSession === null);

  const applyNoteSelection = useCallback((note: HubProjectNote) => {
    const plainText = lexicalStateToPlainText(note.lexicalState);
    setSelectedNoteId(note.id);
    setNoteTitle(note.title);
    setNoteLexicalState(normalizeLexicalState(note.lexicalState));
    setNotePlainText(plainText);
    setSaveStatus('idle');
    setTransportStatus('connecting');
    setEditorLocked(false);
    setConnectionError('');
    setCollaborationSession(null);
    lastSavedFingerprintRef.current = noteFingerprint(note.title, plainText);
  }, []);

  const refreshNotes = useCallback(async () => {
    if (!project || !accessToken) {
      setNotes([]);
      return;
    }

    const result = await listProjectNotesRequest(accessToken, project.id);
    if (result.error || !result.data) {
      setNoteStatus(result.error || 'Unable to load notes.');
      setNotes([]);
      return;
    }

    setNotes(result.data);

    if (requestedNoteId && project) {
      const deepLinkKey = `${project.id}:${requestedNoteId}`;
      if (deepLinkedNoteRef.current !== deepLinkKey) {
        deepLinkedNoteRef.current = deepLinkKey;
        const deepLinkedNote = result.data.find((note) => note.id === requestedNoteId);
        if (deepLinkedNote) {
          applyNoteSelection(deepLinkedNote);
          return;
        }
        setNoteStatus(`Requested note ${requestedNoteId} was not found in this project.`);
      }
    }

    if (!selectedNoteId && result.data[0]) {
      applyNoteSelection(result.data[0]);
      return;
    }

    if (selectedNoteId && !result.data.some((note) => note.id === selectedNoteId)) {
      if (result.data[0]) {
        applyNoteSelection(result.data[0]);
      } else {
        setSelectedNoteId('');
        setNoteTitle('');
        setNoteLexicalState(emptyLexicalState());
        setNotePlainText('');
      }
    }
  }, [accessToken, applyNoteSelection, project, requestedNoteId, selectedNoteId]);

  useEffect(() => {
    deepLinkedNoteRef.current = '';
  }, [project?.id, requestedNoteId]);

  useEffect(() => {
    if (!project || !accessToken || activeTab !== 'notes') {
      return;
    }

    const timerId = window.setTimeout(() => {
      void refreshNotes();
    }, 0);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [project, accessToken, activeTab, refreshNotes]);

  useEffect(() => {
    if (!selectedNote || !project || !accessToken || activeTab !== 'notes') {
      const timerId = window.setTimeout(() => {
        setCollaborationSession(null);
        setConnectionError('');
      }, 0);
      return () => {
        window.clearTimeout(timerId);
      };
    }

    if (editorLocked && canEditNotes) {
      const timerId = window.setTimeout(() => {
        setEditorLocked(false);
      }, 0);
      return () => {
        window.clearTimeout(timerId);
      };
    }

    let cancelled = false;

    void (async () => {
      setTransportStatus('connecting');
      setConnectionError('');
      const result = await createProjectNoteCollaborationSession(accessToken, project.id, selectedNote.id);
      if (cancelled) {
        return;
      }

      if (result.error || !result.data) {
        setCollaborationSession(null);
        setTransportStatus('disconnected');
        setConnectionError(`Realtime unavailable: ${result.error || 'Unable to join collaborative room.'}`);
        if (canEditNotes) {
          setEditorLocked(true);
        }
        return;
      }

      setCollaborationSession(result.data);
      setConnectionError('');
    })();

    return () => {
      cancelled = true;
    };
  }, [accessToken, activeTab, canEditNotes, editorLocked, project, selectedNote]);

  useEffect(() => {
    if (!selectedNoteId || !canEditNotes || editorLocked) {
      return;
    }

    if (transportStatus === 'connected') {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      return;
    }

    if (transportStatus === 'connecting') {
      return;
    }

    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    reconnectTimerRef.current = window.setTimeout(() => {
      setEditorLocked(true);
    }, env.hubCollabReconnectGraceMs);

    return () => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };
  }, [canEditNotes, editorLocked, selectedNoteId, transportStatus]);

  useEffect(() => {
    if (!selectedNote || !selectedNote.updatedSinceLastViewed || !project || !accessToken) {
      return;
    }

    void (async () => {
      const result = await acknowledgeProjectNoteRevision(accessToken, project.id, selectedNote.id, {
        revisionId: selectedNote.latestRevisionId || undefined,
      });
      if (result.error || !result.data) {
        return;
      }

      setNotes((current) =>
        current.map((item) =>
          item.id === result.data?.id
            ? {
                ...item,
                ...result.data,
                updatedSinceLastViewed: false,
              }
            : item,
        ),
      );
    })();
  }, [accessToken, project, selectedNote]);

  useEffect(() => {
    if (!project || !accessToken || !selectedNoteId || !canEditNotes || editorLocked || !collaborationSession) {
      return;
    }

    const fingerprint = noteFingerprint(noteTitle, notePlainText);
    if (fingerprint === lastSavedFingerprintRef.current) {
      return;
    }

    const timerId = window.setTimeout(() => {
      void (async () => {
        setSaveStatus('saving');
        const revisionId = `rev_${crypto.randomUUID()}`;
        const timestamp = new Date().toISOString();
        const contentHash = await hashNoteContent(noteTitle, noteLexicalState, notePlainText);

        const snapshotResult = await createProjectNoteSnapshot(accessToken, project.id, selectedNoteId, {
          noteId: selectedNoteId,
          revisionId,
          actor: sessionSummary.email,
          timestamp,
          plainText: notePlainText,
          contentHash,
          title: noteTitle,
          lexicalState: noteLexicalState,
        });

        const fallbackUpdate =
          snapshotResult.error || !snapshotResult.data
            ? await updateProjectNoteRequest(accessToken, project.id, selectedNoteId, {
                title: noteTitle,
                lexicalState: noteLexicalState,
                revisionId,
                plainText: notePlainText,
                contentHash,
              })
            : null;

        const updatedNote = snapshotResult.data || fallbackUpdate?.data;
        const updateError = snapshotResult.error || fallbackUpdate?.error;

        if (updateError || !updatedNote) {
          setSaveStatus('error');
          setNoteStatus(updateError || 'Unable to save note.');
          return;
        }

        lastSavedFingerprintRef.current = fingerprint;
        setSaveStatus('saved');
        setNoteStatus('Saved');
        setNotes((current) => current.map((note) => (note.id === updatedNote.id ? { ...note, ...updatedNote } : note)));
      })();
    }, 1200);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [
    accessToken,
    canEditNotes,
    collaborationSession,
    editorLocked,
    noteLexicalState,
    notePlainText,
    noteTitle,
    project,
    selectedNoteId,
    sessionSummary.email,
  ]);

  useEffect(() => {
    if (saveStatus === 'saved') {
      announce('Saved');
    }
  }, [announce, saveStatus]);

  useEffect(() => {
    if (connectionStatus === 'disconnected') {
      announce('Reconnecting, edits pending');
    }
    if (connectionStatus === 'locked') {
      announce('Locked. Reload required');
    }
  }, [announce, connectionStatus]);

  useEffect(() => {
    if (selectedNote?.updatedSinceLastViewed) {
      announce('Updated since last viewed');
    }
  }, [announce, selectedNote?.id, selectedNote?.updatedSinceLastViewed]);

  const createNote = async () => {
    if (!project || !accessToken) {
      setNoteStatus('Authenticated project session is required.');
      return;
    }
    if (!canEditNotes) {
      setNoteStatus('You have read-only note access for this project.');
      return;
    }
    if (!noteTitle.trim()) {
      setNoteStatus('Note title is required.');
      return;
    }

    const result = await createProjectNoteRequest(accessToken, project.id, {
      title: noteTitle.trim(),
      lexicalState: emptyLexicalState(),
    });
    if (result.error || !result.data) {
      setNoteStatus(result.error || 'Unable to create note.');
      return;
    }

    const createdNote = result.data;
    setNoteStatus(`Note created: ${createdNote.title}`);
    setNotes((current) => [createdNote, ...current.filter((note) => note.id !== createdNote.id)]);
    applyNoteSelection(createdNote);
  };

  const archiveNote = async () => {
    if (!project || !accessToken || !selectedNoteId) {
      setNoteStatus('Select a note to archive.');
      return;
    }
    if (!canEditNotes) {
      setNoteStatus('You have read-only note access for this project.');
      return;
    }

    const result = await updateProjectNoteRequest(accessToken, project.id, selectedNoteId, {
      archived: true,
    });
    if (result.error) {
      setNoteStatus(result.error);
      return;
    }

    setSelectedNoteId('');
    setNoteTitle('');
    setNoteLexicalState(emptyLexicalState());
    setNotePlainText('');
    setCollaborationSession(null);
    setSaveStatus('idle');
    setNoteStatus('Note archived.');
    await refreshNotes();
  };

  const notifyCollaborators = async () => {
    if (!project || !accessToken || !selectedNoteId) {
      setNoteStatus('Select a note to notify collaborators.');
      return;
    }

    setNotifyPending(true);
    const result = await notifyProjectNoteUpdated(accessToken, project.id, selectedNoteId);
    setNotifyPending(false);

    if (result.error || !result.data) {
      setNoteStatus(result.error || 'Unable to notify collaborators.');
      return;
    }

    setNoteStatus(`Collaborators notified at ${result.data.timestamp}.`);
  };

  const markAsRead = async () => {
    if (!project || !accessToken || !selectedNoteId) {
      return;
    }

    const result = await acknowledgeProjectNoteRevision(accessToken, project.id, selectedNoteId, {
      revisionId: selectedNote?.latestRevisionId || undefined,
    });

    if (result.error || !result.data) {
      return;
    }

    setNotes((current) =>
      current.map((note) =>
        note.id === result.data?.id
          ? {
              ...note,
              ...result.data,
              updatedSinceLastViewed: false,
            }
          : note,
      ),
    );
  };

  if (!project) {
    if (loading) {
      return (
        <Panel title="Loading Project" description="Fetching project details...">
          <p className="text-sm text-muted">Loading...</p>
        </Panel>
      );
    }

    if (error) {
      return (
        <Panel title="Project Access Error" description="Unable to load this project from hub policy service.">
          <p className="text-sm text-danger">{error}</p>
        </Panel>
      );
    }

    return <Navigate to="/projects" replace />;
  }

  if (visibleTabs.length === 0) {
    return <Navigate to="/projects" replace />;
  }

  const scopedEvents = events.filter((event) => !event.projectId || event.projectId === project.id);

  return (
    <ProjectShell project={project}>
      <Panel title="Project Tabs" description="Capability-gated tabs based on project membership.">
        <div role="tablist" aria-label="Project sections" className="flex flex-wrap gap-2">
          {visibleTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setRequestedTab(tab.id)}
              className={
                activeTab === tab.id
                  ? 'rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary'
                  : 'rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary'
              }
            >
              {tab.label}
            </button>
          ))}
        </div>
      </Panel>

      {activeTab === 'activity' ? (
        <Panel title="Project Activity Feed" description="Unified feed filtered to project scope.">
          <DataTable
            caption="Project activity"
            columns={[
              { id: 'time', header: 'Time', render: (event) => event.timestamp },
              { id: 'category', header: 'Category', render: (event) => event.category },
              { id: 'message', header: 'Message', render: (event) => event.message },
            ]}
            rows={scopedEvents}
            rowKey={(event) => event.id}
          />
        </Panel>
      ) : null}

      {activeTab === 'notes' ? (
        <Panel
          title="Notes (Hub)"
          description="Realtime Lexical collaboration with hub-gated room access, calm presence, and revision awareness."
        >
          <LiveRegion message={announcement} />
          <p className="mb-3 text-sm text-muted" aria-live="polite">
            {noteStatus}
          </p>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <div className="rounded-panel border border-border-muted bg-surface p-3">
              <h3 className="heading-4 text-primary">Project Notes</h3>
              <DataTable
                caption="Notes list"
                columns={[
                  {
                    id: 'title',
                    header: 'Title',
                    render: (note: HubProjectNote) => (
                      <button
                        type="button"
                        onClick={() => applyNoteSelection(note)}
                        className="text-left text-sm font-semibold text-primary underline-offset-2 hover:underline"
                      >
                        {note.title}
                      </button>
                    ),
                  },
                  {
                    id: 'state',
                    header: 'State',
                    render: (note: HubProjectNote) =>
                      note.updatedSinceLastViewed ? (
                        <span className="rounded-panel bg-info-subtle px-2 py-1 text-xs font-semibold text-primary">Updated</span>
                      ) : (
                        'Viewed'
                      ),
                  },
                  { id: 'updated', header: 'Updated', render: (note: HubProjectNote) => note.updatedAt },
                ]}
                rows={notes}
                rowKey={(note) => note.id}
              />

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedNoteId('');
                    setNoteTitle('');
                    setNoteLexicalState(emptyLexicalState());
                    setNotePlainText('');
                    setCollaborationSession(null);
                    setSaveStatus('idle');
                    setEditorLocked(false);
                    setNoteStatus('New note draft ready. Enter a title and create.');
                  }}
                  className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
                >
                  New
                </button>
                <button
                  type="button"
                  onClick={createNote}
                  className="rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
                >
                  Create
                </button>
                <button
                  type="button"
                  onClick={archiveNote}
                  disabled={!selectedNoteId || readOnly}
                  className="rounded-panel border border-danger px-3 py-2 text-sm font-semibold text-danger disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Archive
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <div className="rounded-panel border border-border-muted bg-surface p-3">
                <label htmlFor="note-title" className="text-xs font-semibold text-primary">
                  Note title
                </label>
                <input
                  id="note-title"
                  value={noteTitle}
                  onChange={(event) => setNoteTitle(event.target.value)}
                  className="mt-1 w-full rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm"
                  placeholder="Note title"
                />
              </div>

              {selectedNote ? (
                <EditorShell
                  title="Collaborative Lexical Editor"
                  saveStatus={saveStatus}
                  connectionStatus={connectionStatus}
                  connectionDetail={connectionDetail}
                  editorsActive={editorsActive}
                  editorNames={activeEditorNames}
                  updatedSinceLastViewed={Boolean(selectedNote.updatedSinceLastViewed)}
                  readOnly={readOnly}
                  lockingRequiredReload={editorLocked}
                  onNotifyUpdate={notifyCollaborators}
                  notifyPending={notifyPending}
                  onMarkAsRead={markAsRead}
                  onReload={() => {
                    applyNoteSelection(selectedNote);
                    void refreshNotes();
                  }}
                >
                  <div className="space-y-2">
                    <CollaborativeLexicalEditor
                      key={selectedNote.id}
                      projectId={project.id}
                      noteId={selectedNote.id}
                      initialLexicalState={selectedNote.lexicalState}
                      collaborationSession={collaborationSession}
                      userName={sessionSummary.name}
                      editable={!readOnly}
                      onDocumentChange={(payload) => {
                        setNoteLexicalState(payload.lexicalState);
                        setNotePlainText(payload.plainText);
                      }}
                      onConnectionStatusChange={(status) => {
                        setTransportStatus(status);
                      }}
                      onPresenceChange={(activeEditors, names) => {
                        setEditorsActive(activeEditors);
                        setActiveEditorNames(names);
                      }}
                    />
                    <p className="text-xs text-muted">
                      Keyboard formatting: Cmd/Ctrl+B bold, Cmd/Ctrl+I italic, Cmd/Ctrl+K link, and markdown list shortcuts.
                    </p>
                  </div>
                </EditorShell>
              ) : (
                <div className="rounded-panel border border-border-muted bg-surface p-3">
                  <h3 className="heading-4 text-primary">Create a Note</h3>
                  <p className="mt-2 text-sm text-muted">
                    Notes get a dedicated collaboration room after creation. Enter a title and use <strong>Create</strong>.
                  </p>
                </div>
              )}
            </div>
          </div>
        </Panel>
      ) : null}

      {activeTab === 'files' ? (
        <Panel title="Project Files" description="File operations stay in-hub; external UI access remains owner-only.">
          <div className="rounded-panel border border-border-muted bg-surface p-3">
            <p className="text-sm text-muted">Nextcloud mapping is loaded from project metadata in hub-api.</p>
            <dl className="mt-3 grid gap-2 text-sm">
              <div>
                <dt className="font-semibold text-primary">Mapped Nextcloud folder</dt>
                <dd className="text-muted">{project.nextcloudFolder || 'No folder mapping found for this project.'}</dd>
              </div>
              <div>
                <dt className="font-semibold text-primary">Mapped OpenProject id</dt>
                <dd className="text-muted">{project.openProjectProjectId || 'No OpenProject mapping found.'}</dd>
              </div>
            </dl>
            {project.nextcloudFolder ? (
              <a
                href={`${(env.nextcloudBaseUrl || 'https://cloud.eshaansood.org').replace(/\/$/, '')}/apps/files/?dir=${encodeURIComponent(project.nextcloudFolder)}`}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
              >
                Open Project Folder
              </a>
            ) : null}
          </div>
        </Panel>
      ) : null}

      {activeTab === 'automations' ? (
        <Panel title="Automations" description="Automation assignments for this project are managed centrally.">
          <div className="rounded-panel border border-border-muted bg-surface p-3">
            <p className="text-sm text-muted">
              {env.n8nWakeWebhook
                ? 'n8n webhook integration is configured for this environment.'
                : 'n8n webhook integration is not configured in this environment.'}
            </p>
            {n8nService?.appUrl ? (
              <a
                href={n8nService.appUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
              >
                Open n8n Workspace
              </a>
            ) : null}
          </div>
        </Panel>
      ) : null}
    </ProjectShell>
  );
};
