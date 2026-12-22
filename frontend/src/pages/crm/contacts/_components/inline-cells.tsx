import { useEffect, useRef, useState } from "react";
import { Select, TextInput } from "@mantine/core";

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 2: "Grid layout with inline
// editing"). Two small, presentational cells used only by pages/crm/contacts/index.tsx's grid - a
// click puts the cell into edit mode, Enter/blur commits (calling `onSave`, which the page wires to
// a PATCH /crm/contacts/:id), Escape cancels. Built on the SAME Mantine inputs every other form in
// this codebase already uses (TextInput/Select) - no new input/table library.

export function InlineTextCell({ value, onSave, placeholder, disabled = false, type = "text" }: { value: string; onSave: (next: string) => Promise<void> | void; placeholder?: string; disabled?: boolean; type?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);

  async function commit() {
    setEditing(false);
    if (draft === value) return;
    setSaving(true);
    try {
      await onSave(draft);
    } finally {
      setSaving(false);
    }
  }

  if (disabled) return <span className="text-sm text-gray-400">{value || "-"}</span>;

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="block w-full truncate rounded px-1 py-0.5 text-start text-sm hover:bg-gray-50"
        title={value || undefined}
      >
        {saving ? "..." : value || <span className="text-gray-400">{placeholder || "-"}</span>}
      </button>
    );
  }

  return (
    <TextInput
      ref={ref}
      size="xs"
      type={type}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          setDraft(value);
          setEditing(false);
        }
      }}
    />
  );
}

export function InlineSelectCell({
  value,
  options,
  onSave,
  placeholder,
  clearable = true,
}: {
  value: string;
  options: { value: string; label: string }[];
  onSave: (next: string) => Promise<void> | void;
  placeholder?: string;
  clearable?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const label = options.find((o) => o.value === value)?.label || value;

  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)} className="block w-full truncate rounded px-1 py-0.5 text-start text-sm hover:bg-gray-50">
        {saving ? "..." : label || <span className="text-gray-400">{placeholder || "-"}</span>}
      </button>
    );
  }

  return (
    <Select
      size="xs"
      autoFocus
      value={value || null}
      data={options}
      clearable={clearable}
      searchable
      onDropdownClose={() => setEditing(false)}
      onChange={async (v) => {
        setEditing(false);
        const next = v || "";
        if (next === value) return;
        setSaving(true);
        try {
          await onSave(next);
        } finally {
          setSaving(false);
        }
      }}
    />
  );
}
