import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';

type CaptureDestination = 'tasks' | 'reminder' | 'calendar';

interface CaptureEntry {
  id: string;
  previewText: string;
  createdAt: string;
  actioned: boolean;
  actionedAt: string | null;
  actionedDestination: CaptureDestination | null;
  archived: boolean;
}

interface InboxCaptureModuleSkinProps {
  sizeTier: 'S' | 'M' | 'L';
  storageKey: string;
  onCreateCapture: (intent: 'inbox' | 'project-task' | 'reminder' | 'event', seedText?: string) => void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const parseEntries = (raw: string | null): CaptureEntry[] => {
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .map((item): CaptureEntry | null => {
        if (!item || typeof item !== 'object') {
          return null;
        }
        const value = item as Record<string, unknown>;
        if (typeof value.id !== 'string' || typeof value.previewText !== 'string' || typeof value.createdAt !== 'string') {
          return null;
        }
        const actionedDestination = value.actionedDestination;
        const destination =
          actionedDestination === 'tasks' || actionedDestination === 'reminder' || actionedDestination === 'calendar'
            ? actionedDestination
            : null;
        return {
          id: value.id,
          previewText: value.previewText,
          createdAt: value.createdAt,
          actioned: Boolean(value.actioned),
          actionedAt: typeof value.actionedAt === 'string' ? value.actionedAt : null,
          actionedDestination: destination,
          archived: Boolean(value.archived),
        };
      })
      .filter((entry): entry is CaptureEntry => Boolean(entry));
  } catch {
    return [];
  }
};

const destinationLabel: Record<CaptureDestination, string> = {
  tasks: 'Tasks',
  reminder: 'Reminder',
  calendar: 'Calendar',
};

const destinationIntent: Record<CaptureDestination, 'project-task' | 'reminder' | 'event'> = {
  tasks: 'project-task',
  reminder: 'reminder',
  calendar: 'event',
};

const clipPreview = (value: string): string => {
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    return 'Untitled capture';
  }
  if (trimmed.length <= 120) {
    return trimmed;
  }
  return `${trimmed.slice(0, 117)}...`;
};

const isActionedPastThreshold = (entry: CaptureEntry, nowMs: number): boolean => {
  if (!entry.actioned || !entry.actionedAt) {
    return false;
  }
  const stamp = Number(new Date(entry.actionedAt));
  if (!Number.isFinite(stamp)) {
    return false;
  }
  return nowMs - stamp >= DAY_MS;
};

const InlineEditor = ({
  onSave,
  rows,
}: {
  onSave: (text: string) => void;
  rows: number;
}) => {
  const [text, setText] = useState('');

  return (
    <div className="rounded-control border border-border-muted bg-surface">
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={rows}
        className="w-full resize-y border-0 bg-transparent px-sm py-sm text-sm text-text outline-none"
        placeholder="Write what you need to capture..."
        aria-label="Capture editor"
      />
      <div className="flex justify-end border-t border-border-muted px-xs py-1">
        <button
          type="button"
          onClick={() => {
            const next = text.trim();
            if (!next) {
              return;
            }
            onSave(next);
            setText('');
          }}
          className="rounded-control bg-primary px-sm py-1 text-xs font-medium text-on-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          Save
        </button>
      </div>
    </div>
  );
};

const CaptureBar = ({
  entry,
  onOpen,
  onAction,
  onArchive,
  onDelete,
  showDelete,
}: {
  entry: CaptureEntry;
  onOpen: (entry: CaptureEntry) => void;
  onAction: (entryId: string, destination: CaptureDestination) => void;
  onArchive: (entryId: string) => void;
  onDelete: (entryId: string) => void;
  showDelete: boolean;
}) => {
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [supportsHover, setSupportsHover] = useState(true);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia('(hover: hover)');
    const update = () => setSupportsHover(mediaQuery.matches);
    update();

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', update);
      return () => {
        mediaQuery.removeEventListener('change', update);
      };
    }

    mediaQuery.addListener(update);
    return () => {
      mediaQuery.removeListener(update);
    };
  }, []);

  const actionsVisible = hovered || focusWithin || !supportsHover;
  const onBlurWithin = (nextTarget: EventTarget | null) => {
    if (!containerRef.current?.contains(nextTarget as Node | null)) {
      setFocusWithin(false);
      setHovered(false);
    }
  };

  const onEscapeKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') {
      setHovered(false);
      event.currentTarget.blur();
    }
  };

  return (
    <div
      ref={containerRef}
      className="relative rounded-control bg-surface-elevated px-sm py-xs"
      style={{ paddingLeft: 'calc(var(--space-sm) + 6px)', opacity: entry.archived ? 0.5 : 1 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        if (containerRef.current?.contains(document.activeElement)) {
          return;
        }
        setHovered(false);
      }}
    >
      <div
        aria-hidden="true"
        className="absolute bottom-0 left-0 top-0 w-[3px] rounded-l-control"
        style={{ background: entry.actioned ? 'var(--color-capture-rail-actioned)' : 'var(--color-capture-rail)' }}
      />

      <button
        type="button"
        onClick={() => onOpen(entry)}
        onFocus={() => {
          setHovered(true);
          setFocusWithin(true);
        }}
        onBlur={(event) => onBlurWithin(event.relatedTarget)}
        onKeyDown={onEscapeKey}
        className="w-full text-left text-[13px] font-medium text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        style={{
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}
      >
        {entry.previewText}
      </button>

      <div className="mt-1 flex items-center justify-between gap-xs">
        <span className="text-[11px] text-text-secondary">{entry.createdAt}</span>
        {showDelete ? (
          <button
            type="button"
            onClick={() => onDelete(entry.id)}
            className="text-[11px] text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            Delete
          </button>
        ) : entry.actioned ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-primary" aria-label={entry.actionedDestination ? `Sent to ${destinationLabel[entry.actionedDestination]}` : 'Actioned'}>
            <span aria-hidden="true">✓</span>
            {entry.actionedDestination ? destinationLabel[entry.actionedDestination] : 'Actioned'}
          </span>
        ) : (
          <div
            className="flex items-center gap-1"
            style={{ opacity: actionsVisible ? 1 : 0, pointerEvents: actionsVisible ? 'auto' : 'none' }}
          >
            {(['tasks', 'reminder', 'calendar'] as CaptureDestination[]).map((destination) => (
              <button
                key={destination}
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onAction(entry.id, destination);
                }}
                onFocus={() => {
                  setHovered(true);
                  setFocusWithin(true);
                }}
                onBlur={(event) => onBlurWithin(event.relatedTarget)}
                onKeyDown={onEscapeKey}
                tabIndex={actionsVisible ? 0 : -1}
                className="rounded-control border border-border-muted px-1 py-[2px] text-[11px] text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                To {destinationLabel[destination]}
              </button>
            ))}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onArchive(entry.id);
              }}
              onFocus={() => {
                setHovered(true);
                setFocusWithin(true);
              }}
              onBlur={(event) => onBlurWithin(event.relatedTarget)}
              onKeyDown={onEscapeKey}
              tabIndex={actionsVisible ? 0 : -1}
              className="text-[11px] text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              Archive
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export const InboxCaptureModuleSkin = ({ sizeTier, storageKey, onCreateCapture }: InboxCaptureModuleSkinProps) => {
  const [entries, setEntries] = useState<CaptureEntry[]>(() => {
    if (typeof window === 'undefined') {
      return [];
    }
    return parseEntries(window.localStorage.getItem(storageKey));
  });
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    window.localStorage.setItem(storageKey, JSON.stringify(entries));
  }, [entries, storageKey]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setEntries((current) =>
        current.map((entry) =>
          !entry.archived && isActionedPastThreshold(entry, now)
            ? {
                ...entry,
                archived: true,
              }
            : entry,
        ),
      );
    }, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  const liveEntries = useMemo(() => entries.filter((entry) => !entry.archived), [entries]);
  const archivedEntries = useMemo(() => entries.filter((entry) => entry.archived), [entries]);

  const addEntry = (text: string) => {
    const preview = clipPreview(text);
    const now = new Date().toLocaleString();
    setEntries((current) => [
      {
        id: `capture-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        previewText: preview,
        createdAt: now,
        actioned: false,
        actionedAt: null,
        actionedDestination: null,
        archived: false,
      },
      ...current,
    ]);
    setAnnouncement('Capture saved.');
  };

  const onAction = (entryId: string, destination: CaptureDestination) => {
    const nowIso = new Date().toISOString();
    const target = entries.find((entry) => entry.id === entryId);
    setEntries((current) =>
      current.map((entry) =>
        entry.id === entryId
          ? {
              ...entry,
              actioned: true,
              actionedAt: nowIso,
              actionedDestination: destination,
            }
          : entry,
      ),
    );
    if (target) {
      onCreateCapture(destinationIntent[destination], target.previewText);
      setAnnouncement(`Capture sent to ${destinationLabel[destination]}.`);
    }
  };

  const onArchive = (entryId: string) => {
    setEntries((current) => current.map((entry) => (entry.id === entryId ? { ...entry, archived: true } : entry)));
    setAnnouncement('Capture archived.');
  };

  const onDelete = (entryId: string) => {
    setEntries((current) => current.filter((entry) => entry.id !== entryId));
    setAnnouncement('Capture deleted.');
  };

  const onOpen = (entry: CaptureEntry) => {
    onCreateCapture('inbox', entry.previewText);
  };

  const visibleEntries = sizeTier === 'M' ? liveEntries.slice(0, 5) : liveEntries;
  const showEditor = sizeTier !== 'S';
  const showArchivedSection = sizeTier === 'L' && archivedEntries.length > 0;

  return (
    <div className="rounded-panel border border-border-muted bg-surface-elevated p-sm">
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>

      <div className="mb-xs flex items-center justify-between gap-xs">
        <span className="text-xs font-bold uppercase tracking-wide text-muted">Captures</span>
        <button
          type="button"
          onClick={() => onCreateCapture('inbox')}
          className="h-7 w-7 rounded-control border border-border-muted text-sm text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          aria-label="New capture"
        >
          +
        </button>
      </div>

      {showEditor ? <InlineEditor rows={sizeTier === 'L' ? 6 : 4} onSave={addEntry} /> : null}

      <div className={showEditor ? 'mt-sm' : ''}>
        {visibleEntries.length === 0 ? (
          <p className="m-0 py-sm text-center font-heading text-sm text-muted">What's on your mind?</p>
        ) : (
          <div className="space-y-1">
            {visibleEntries.map((entry) => (
              <CaptureBar
                key={entry.id}
                entry={entry}
                onOpen={onOpen}
                onAction={onAction}
                onArchive={onArchive}
                onDelete={onDelete}
                showDelete={false}
              />
            ))}
          </div>
        )}
      </div>

      {showArchivedSection ? (
        <div className="mt-xs">
          <button
            type="button"
            onClick={() => setArchiveOpen((current) => !current)}
            aria-expanded={archiveOpen}
            className="text-xs text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            {archiveOpen ? 'Hide' : 'Archived'} ({archivedEntries.length})
          </button>

          {archiveOpen ? (
            <div className="mt-1 space-y-1">
              {archivedEntries.map((entry) => (
                <CaptureBar
                  key={entry.id}
                  entry={entry}
                  onOpen={onOpen}
                  onAction={onAction}
                  onArchive={onArchive}
                  onDelete={onDelete}
                  showDelete
                />
              ))}
              <button
                type="button"
                onClick={() => {
                  setEntries((current) => current.filter((entry) => !entry.archived));
                  setAnnouncement('Archived captures cleared.');
                }}
                className="text-xs text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                Clear all archived
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
