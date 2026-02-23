import { useEffect, useState } from 'react';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { useActivity } from '../context/ActivityContext';
import { useSmartWakeContext } from '../context/SmartWakeContext';
import {
  createFolder,
  generateShareLink,
  listRecentFiles,
  requestDownloadBundle,
  uploadFile,
} from '../services/nextcloudService';
import type { HubFile } from '../types/domain';

export const FilesPanel = () => {
  const { addEvent } = useActivity();
  const { ensureReady, runWorkflow, beginUpload, endUpload, touchService } = useSmartWakeContext();
  const [folderName, setFolderName] = useState('Incident-Review-Feb-2026');
  const [files, setFiles] = useState<HubFile[]>([]);
  const [selectedUploadFile, setSelectedUploadFile] = useState<File | null>(null);
  const [status, setStatus] = useState('Loading recent files...');

  useEffect(() => {
    void (async () => {
      const result = await runWorkflow(listRecentFiles);
      if (result.blockedReason || result.error || !result.data) {
        setStatus(result.blockedReason || result.error || 'Unable to load files');
        return;
      }
      setFiles(result.data);
      setStatus('Files loaded');
    })();
  }, [runWorkflow]);

  const onCreateFolder = async () => {
    touchService('nextcloud');
    const wakeError = await ensureReady('nextcloud');
    if (wakeError) {
      setStatus(wakeError);
      return;
    }

    const result = await runWorkflow(() => createFolder(folderName));
    if (result.blockedReason || result.error) {
      setStatus(result.blockedReason || result.error || 'Folder creation failed');
      return;
    }

    setStatus(`Folder created: ${folderName}`);
    addEvent({ category: 'file', message: `Created folder ${folderName}` });
  };

  const onShare = async (fileId: string) => {
    touchService('nextcloud');
    const wakeError = await ensureReady('nextcloud');
    if (wakeError) {
      setStatus(wakeError);
      return;
    }

    const result = await runWorkflow(() => generateShareLink(fileId));
    if (result.blockedReason || result.error || !result.data) {
      setStatus(result.blockedReason || result.error || 'Share link creation failed');
      return;
    }

    setFiles((existing) =>
      existing.map((file) =>
        file.id === fileId ? { ...file, sharedUrl: result.data?.shareUrl } : file,
      ),
    );

    setStatus('Workflow complete');
    addEvent({ category: 'file', message: `Generated share link for ${fileId}` });
  };

  const onDownloadBundle = async () => {
    touchService('nextcloud');
    const wakeError = await ensureReady('nextcloud');
    if (wakeError) {
      setStatus(wakeError);
      return;
    }

    const result = await runWorkflow(requestDownloadBundle);
    if (result.blockedReason || result.error) {
      setStatus(result.blockedReason || result.error || 'Bundle request failed');
      return;
    }

    setStatus('Workflow complete');
    addEvent({ category: 'file', message: 'Triggered automation for download bundle.' });
  };

  const onUpload = async () => {
    if (!selectedUploadFile) {
      setStatus('Choose a file before upload.');
      return;
    }

    beginUpload('nextcloud');
    try {
      const wakeError = await ensureReady('nextcloud');
      if (wakeError) {
        setStatus(wakeError);
        return;
      }

      const result = await runWorkflow(() => uploadFile(selectedUploadFile));
      if (result.blockedReason || result.error || !result.data) {
        setStatus(result.blockedReason || result.error || 'Upload failed');
        return;
      }

      setFiles((existing) => [result.data as HubFile, ...existing]);
      setStatus('Workflow complete');
      addEvent({ category: 'file', message: `Uploaded file ${selectedUploadFile.name}` });
      setSelectedUploadFile(null);
    } finally {
      endUpload('nextcloud');
    }
  };

  return (
    <Panel
      title="Nextcloud Files"
      description="Phase 6: folder creation, upload, recent files, sharing, and bundle automation."
    >
      <p className="mb-3 text-sm text-muted" aria-live="polite">
        {status}
      </p>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex min-w-64 flex-1 flex-col gap-1">
          <label className="text-sm font-semibold text-primary" htmlFor="folder-name">
            New Folder Name
          </label>
          <input
            id="folder-name"
            value={folderName}
            onChange={(event) => setFolderName(event.target.value)}
            className="rounded-panel border border-border-muted bg-surface px-3 py-2"
          />
        </div>
        <button
          type="button"
          onClick={onCreateFolder}
          className="rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
        >
          Create Folder
        </button>
        <button
          type="button"
          onClick={onDownloadBundle}
          className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
        >
          Download Bundle via Automation
        </button>
      </div>

      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-panel border border-border-muted bg-surface p-3">
        <div className="flex min-w-72 flex-1 flex-col gap-1">
          <label className="text-sm font-semibold text-primary" htmlFor="upload-file-input">
            Upload File
          </label>
          <input
            id="upload-file-input"
            type="file"
            onChange={(event) => setSelectedUploadFile(event.target.files?.[0] ?? null)}
            className="rounded-panel border border-border-muted bg-surface px-3 py-2"
          />
        </div>
        <button
          type="button"
          onClick={onUpload}
          className="rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
        >
          Upload
        </button>
      </div>

      <DataTable
        caption="Recent files"
        columns={[
          { id: 'name', header: 'File', render: (file: HubFile) => file.name },
          { id: 'updated', header: 'Updated', render: (file: HubFile) => file.updatedAt },
          { id: 'size', header: 'Size', render: (file: HubFile) => file.size },
          {
            id: 'actions',
            header: 'Actions',
            render: (file: HubFile) => (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onShare(file.id)}
                  className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                >
                  Share Link
                </button>
                {file.sharedUrl ? (
                  <a
                    href={file.sharedUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-panel bg-info-subtle px-2 py-1 text-xs font-semibold text-primary"
                  >
                    Open Share
                  </a>
                ) : null}
              </div>
            ),
          },
        ]}
        rows={files}
        rowKey={(file) => file.id}
      />
    </Panel>
  );
};
