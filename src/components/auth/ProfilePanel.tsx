import { useRef, useState } from 'react';
import { useAuthz } from '../../context/AuthzContext';
import { AccessibleDialog } from '../ui/AccessibleDialog';
import { Cluster } from '../layout/Cluster';

export const ProfilePanel = () => {
  const { sessionSummary, signOut } = useAuthz();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const onSignOut = () => {
    void signOut();
    setOpen(false);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Open profile panel"
        onClick={() => setOpen(true)}
        className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
      >
        Profile
      </button>

      <AccessibleDialog
        open={open}
        title="Profile Panel"
        description="Session identity and account actions."
        onClose={() => setOpen(false)}
        triggerRef={triggerRef}
      >
        <div className="space-y-3">
          <p className="text-sm text-text">
            <span className="font-semibold text-primary">Name:</span> {sessionSummary.name}
          </p>
          <p className="text-sm text-text">
            <span className="font-semibold text-primary">Role:</span> {sessionSummary.role}
          </p>
          <p className="text-sm text-text">
            <span className="font-semibold text-primary">Email:</span> {sessionSummary.email}
          </p>

          <Cluster gap="sm">
            <button
              type="button"
              onClick={onSignOut}
              className="rounded-panel bg-danger px-3 py-2 text-sm font-semibold text-on-primary"
            >
              Sign out
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
            >
              Close
            </button>
          </Cluster>
        </div>
      </AccessibleDialog>
    </>
  );
};
