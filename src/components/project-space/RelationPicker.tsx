import { useEffect, useMemo, useRef, useState } from 'react';
import { searchRelationRecords, type HubRelationSearchRecord } from '../../services/hubContractApi';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';

export interface RelationFieldOption {
  field_id: string;
  name: string;
  target_collection_id: string | null;
}

interface RelationPickerProps {
  accessToken: string;
  projectId: string;
  fromRecordId: string;
  relationFields: RelationFieldOption[];
  disabled?: boolean;
  onAddRelation: (payload: { to_record_id: string; via_field_id: string }) => Promise<void>;
}

export const RelationPicker = ({
  accessToken,
  projectId,
  fromRecordId,
  relationFields,
  disabled = false,
  onAddRelation,
}: RelationPickerProps) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<HubRelationSearchRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [selectedFieldId, setSelectedFieldId] = useState<string>('');

  const selectedField = useMemo(
    () => relationFields.find((field) => field.field_id === selectedFieldId) || null,
    [relationFields, selectedFieldId],
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      void searchRelationRecords(accessToken, projectId, query, {
        limit: 20,
        exclude_record_id: fromRecordId,
        collection_id: selectedField?.target_collection_id || undefined,
      })
        .then((items) => {
          if (cancelled) {
            return;
          }
          setResults(items);
        })
        .catch((loadError) => {
          if (cancelled) {
            return;
          }
          setResults([]);
          setError(loadError instanceof Error ? loadError.message : 'Failed to load records.');
        })
        .finally(() => {
          if (!cancelled) {
            setLoading(false);
          }
        });
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [accessToken, fromRecordId, open, projectId, query, selectedField?.target_collection_id]);

  const selectedRecord = useMemo(
    () => results.find((item) => item.record_id === selectedRecordId) || null,
    [results, selectedRecordId],
  );

  const closePicker = () => {
    setOpen(false);
    window.setTimeout(() => {
      triggerRef.current?.focus();
    }, 0);
  };

  return (
    <Popover open={open} onOpenChange={(nextOpen) => {
      setOpen(nextOpen);
      if (nextOpen) {
        setSelectedFieldId((current) => {
          if (relationFields.length === 1) {
            return relationFields[0].field_id;
          }
          if (current && relationFields.some((field) => field.field_id === current)) {
            return current;
          }
          return relationFields[0]?.field_id || '';
        });
        setSelectedRecordId(null);
      }
      if (!nextOpen) {
        setLoading(false);
        window.setTimeout(() => {
          triggerRef.current?.focus();
        }, 0);
      }
    }}
    >
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled || relationFields.length === 0}
          className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary disabled:cursor-not-allowed disabled:opacity-60"
          aria-label="Add relation"
          data-testid="relation-picker-trigger"
        >
          Add relation
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(34rem,90vw)] p-3">
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-semibold text-primary" htmlFor="relation-field-select">
              Relation field
            </label>
            <select
              id="relation-field-select"
              value={selectedFieldId}
              onChange={(event) => {
                setSelectedFieldId(event.target.value);
                setSelectedRecordId(null);
              }}
              className="w-full rounded-panel border border-border-muted bg-surface px-2 py-1.5 text-sm text-text"
              aria-label="Relation field"
              disabled={relationFields.length <= 1}
            >
              {relationFields.map((field) => (
                <option key={field.field_id} value={field.field_id}>
                  {field.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-primary" htmlFor="relation-target-search">
              Target record
            </label>
            <input
              id="relation-target-search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSelectedRecordId(null);
              }}
              className="w-full rounded-panel border border-border-muted bg-surface px-2 py-1.5 text-sm text-text"
              placeholder="Search records"
              aria-label="Search target record"
            />
          </div>

          <div className="max-h-56 space-y-1 overflow-auto rounded-panel border border-border-muted p-1" role="listbox" aria-label="Relation target results">
            {loading ? <p className="px-2 py-2 text-xs text-muted">Loading...</p> : null}
            {!loading && error ? <p className="px-2 py-2 text-xs text-danger">{error}</p> : null}
            {!loading && !error && results.length === 0 ? <p className="px-2 py-2 text-xs text-muted">No records found.</p> : null}
            {!loading && !error
              ? results.map((item) => {
                  const selected = selectedRecordId === item.record_id;
                  return (
                    <button
                      key={item.record_id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`block w-full rounded-panel px-2 py-1.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                        selected ? 'bg-muted-subtle text-primary' : 'text-text hover:bg-muted-subtle'
                      }`}
                      onClick={() => setSelectedRecordId(item.record_id)}
                    >
                      <span className="font-semibold">{item.title || 'Untitled record'}</span>
                      <span className="ml-2 text-muted">{item.collection_name || item.collection_id}</span>
                    </button>
                  );
                })
              : null}
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className="rounded-panel border border-border-muted px-3 py-1.5 text-sm text-primary"
              onClick={closePicker}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!selectedRecord || !selectedFieldId || submitting}
              className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary disabled:cursor-not-allowed disabled:opacity-60"
              data-testid="relation-picker-confirm"
              onClick={() => {
                if (!selectedRecord || !selectedFieldId) {
                  return;
                }
                setSubmitting(true);
                setError(null);
                void onAddRelation({
                  to_record_id: selectedRecord.record_id,
                  via_field_id: selectedFieldId,
                })
                  .then(() => {
                    setQuery('');
                    setSelectedRecordId(null);
                    closePicker();
                  })
                  .catch((submitError) => {
                    setError(submitError instanceof Error ? submitError.message : 'Failed to add relation.');
                  })
                  .finally(() => {
                    setSubmitting(false);
                  });
              }}
            >
              {submitting ? 'Adding...' : 'Add'}
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
};
