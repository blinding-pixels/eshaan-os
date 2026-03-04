import { Toaster as Sonner } from 'sonner';

export const Toaster = () => (
  <Sonner
    theme="dark"
    toastOptions={{
      classNames: {
        toast:
          'rounded-panel border border-subtle bg-elevated text-text shadow-soft',
        title: 'text-sm font-semibold text-primary',
        description: 'text-sm text-muted',
        actionButton:
          'rounded-control border border-subtle bg-accent px-2 py-1 text-xs font-semibold text-on-primary',
        cancelButton:
          'rounded-control border border-subtle bg-surface px-2 py-1 text-xs font-semibold text-primary',
      },
    }}
  />
);
