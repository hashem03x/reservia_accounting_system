import { useEffect, useRef, useState } from "react";
import { useDebounce } from "use-debounce";
import { Select, TextInput } from "@mantine/core";

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 2: "Grid layout with inline
// editing"). Two small, presentational cells used only by pages/crm/contacts/index.tsx's grid - a
// click puts the cell into edit mode, Enter/blur commits (calling `onSave`, which the page wires to
// a PATCH /crm/contacts/:id), Escape cancels. Built on the SAME Mantine inputs every other form in
// this codebase already uses (TextInput/Select) - no new input/table library.
//
// `validate` (gap-fill, 23 Dec 2026): an optional while-typing check (mobile/email columns wire in
// utils/crm/contactValidation.ts here - see pages/crm/contacts/index.tsx). Never shown for an
// empty/still-being-typed value - only once the value has been stable for a short pause (debounce)
// or the cell is blurred - and ALWAYS re-checked at commit time: an invalid value keeps the cell
// open with its error showing rather than silently saving it or discarding the edit.

export function InlineTextCell({
  value,
  onSave,
  placeholder,
  disabled = false,
  type = "text",
  validate,
}: {
  value: string;
  onSave: (next: string) => Promise<void> | void;
  placeholder?: string;
  disabled?: boolean;
  type?: string;
  validate?: (next: string) => string | null;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const [debouncedDraft] = useDebounce(draft, 400);

  useEffect(() => {
    if (!editing) {
      setDraft(value);
      setTouched(false);
    }
  }, [value, editing]);

  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);

  const validationError = validate ? validate(draft) : null;
  const showError = !!validationError && (touched || debouncedDraft === draft);

  async function commit() {
    setTouched(true);
    // Always re-validate before allowing save - never just on submit. An invalid value keeps the
    // cell open (never silently saved, never silently reverted) so the error stays visible.
    if (validate && validate(draft)) return;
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
      onChange={(e) => {
        setDraft(e.target.value);
        // Correcting a flagged error must not instantly re-flag it keystroke-by-keystroke.
        setTouched(false);
      }}
      onBlur={commit}
      error={showError ? validationError : null}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          setDraft(value);
          setTouched(false);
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
