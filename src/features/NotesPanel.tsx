import { Panel } from '../components/layout/Panel';

export const NotesPanel = () => {
  return (
    <Panel
      title="Notes (Hub)"
      description="Notes remain in-place as a stable Hub tab and will be implemented natively in the hub backend."
    >
      <div className="rounded-panel border border-border-muted bg-surface p-4">
        <h3 className="heading-4 text-primary">Hub Notes Placeholder</h3>
        <p className="mt-2 text-sm text-muted">
          Notes are intentionally disabled while the invite-only policy and project membership data model are being finalized.
        </p>
        <p className="mt-2 text-sm text-muted">
          Existing navigation remains stable as <strong>Notes (Hub)</strong> with no external dependency.
        </p>
      </div>
    </Panel>
  );
};
