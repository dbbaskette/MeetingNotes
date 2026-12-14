import { useState, useEffect } from 'react';
import { api } from '../ipc/client';

export function OwnerField({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (name: string, id?: string) => void;
  disabled?: boolean;
}) {
  const [people, setPeople] = useState<{ id: string; displayName: string }[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    void api.speakers
      .list()
      .then((rows) => {
        if (active) setPeople(rows);
      })
      .catch(() => {
        if (active) setPeople([]);
      });
    return () => {
      active = false;
    };
  }, [open]);
  const hits = people
    .filter((p) => p.displayName.toLocaleLowerCase().includes(value.trim().toLocaleLowerCase()))
    .slice(0, 12);
  return (
    <div
      className="min-w-0 flex-1"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <input
        aria-label="Owner"
        disabled={disabled}
        placeholder="Owner (optional)"
        className="input-sm w-full"
        maxLength={200}
        value={value}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
      />
      {open && hits.length > 0 && (
        <div className="max-h-28 overflow-auto border border-surface-border rounded-lg text-sm">
          {hits.map((p) => (
            <button
              type="button"
              className="block text-left w-full p-1 hover:bg-surface-sunken"
              key={p.id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(p.displayName, p.id);
                setOpen(false);
              }}
            >
              {p.displayName}
              {people.some((a) => a.id !== p.id && a.displayName === p.displayName)
                ? ' · ' + p.id.slice(-6)
                : ''}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
