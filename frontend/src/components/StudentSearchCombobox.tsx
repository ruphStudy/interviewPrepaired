import React, { useEffect, useId, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import instituteApi, { InstituteEntityStatus, InstituteStudent } from '../api/instituteApi';

/**
 * Server-backed searchable student picker (QA-5). The institute student list endpoints cap a page at 100,
 * so a <select> filled once from the first page can never offer student #101 onwards. This combobox asks
 * the backend students list (`search` on first name, last name, email and enrollment number) as the user
 * types, so any student on the roster can be found. ARIA 1.2 combobox + listbox pattern: the input owns the
 * popup, ArrowUp/ArrowDown move the active option, Enter picks it, Escape closes (a second Escape clears the
 * typed text), and a clear button resets the selection. Responses that arrive after a newer query are ignored.
 */
export interface StudentSearchComboboxProps {
  organizationId: string;
  /** Selected student id, or '' for "all students". */
  value: string;
  onChange: (studentId: string, student: InstituteStudent | null) => void;
  /** Accessible name of the input (rendered as a visually hidden label). */
  label: string;
  /** Text of the "no student selected" option and the input placeholder. */
  allLabel?: string;
  /** Optional status filter sent with every search. */
  status?: InstituteEntityStatus;
  /** Name to show for `value` when it was not picked through this control (e.g. restored state). */
  selectedName?: string;
  pageSize?: number;
  debounceMs?: number;
  className?: string;
}

export const studentFullName = (s: Pick<InstituteStudent, 'firstName' | 'lastName'>) => `${s.firstName} ${s.lastName || ''}`.trim();

const StudentSearchCombobox: React.FC<StudentSearchComboboxProps> = ({
  organizationId,
  value,
  onChange,
  label,
  allLabel = 'All students',
  status,
  selectedName,
  pageSize = 20,
  debounceMs = 250,
  className = 'w-64',
}) => {
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const listId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<InstituteStudent[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [selected, setSelected] = useState<InstituteStudent | null>(null);
  const requestSeq = useRef(0);

  const selectedLabel = value ? (selected && selected.id === value ? studentFullName(selected) : selectedName || value) : '';
  // Option 0 is always "all students" so the filter can be cleared from the keyboard as well.
  const options: Array<InstituteStudent | null> = [null, ...results];

  useEffect(() => {
    if (!open || !organizationId) return;
    const term = query.trim();
    const seq = ++requestSeq.current;
    setLoading(true);
    setSearchError(null);
    const timer = window.setTimeout(async () => {
      try {
        const response = await instituteApi.listStudents(organizationId, {
          search: term || undefined,
          status,
          limit: pageSize,
        });
        if (seq !== requestSeq.current) return; // a newer query was issued; drop this stale response
        setResults(response.data.students);
        setTotal(response.data.pagination.total);
        setActiveIndex(-1);
      } catch (err: unknown) {
        if (seq !== requestSeq.current) return;
        setResults([]);
        setTotal(0);
        setSearchError(err instanceof Error && err.message ? err.message : 'Failed to search students');
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    }, debounceMs);
    return () => window.clearTimeout(timer);
  }, [open, query, organizationId, status, pageSize, debounceMs]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = document.getElementById(optionId(activeIndex));
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
    // optionId is derived from a stable id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, open]);

  const openList = () => {
    if (!open) {
      setQuery('');
      setOpen(true);
    }
  };

  const close = () => {
    setOpen(false);
    setActiveIndex(-1);
    // Invalidate any in-flight request so its response cannot repopulate a closed list.
    requestSeq.current += 1;
    setLoading(false);
  };

  const choose = (student: InstituteStudent | null) => {
    setSelected(student);
    close();
    setQuery('');
    if ((student?.id ?? '') !== value) onChange(student?.id ?? '', student);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!open) {
          openList();
          return;
        }
        setActiveIndex((i) => Math.min(options.length - 1, i + 1));
        return;
      case 'ArrowUp':
        e.preventDefault();
        if (!open) {
          openList();
          return;
        }
        setActiveIndex((i) => Math.max(0, i - 1));
        return;
      case 'Home':
        if (open) {
          e.preventDefault();
          setActiveIndex(0);
        }
        return;
      case 'End':
        if (open) {
          e.preventDefault();
          setActiveIndex(options.length - 1);
        }
        return;
      case 'Enter':
        if (open && activeIndex >= 0 && activeIndex < options.length) {
          e.preventDefault();
          choose(options[activeIndex]);
        }
        return;
      case 'Escape':
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          close();
          setQuery('');
        }
        return;
      case 'Tab':
        if (open) close();
        return;
      default:
        return;
    }
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && listRef.current?.contains(next)) return;
    if (open) close();
  };

  const clear = () => {
    setSelected(null);
    setQuery('');
    close();
    if (value) onChange('', null);
    inputRef.current?.focus();
  };

  const statusText = loading
    ? 'Searching students…'
    : searchError
      ? "Couldn't search students. Try again."
      : results.length === 0
        ? query.trim()
          ? 'No students match this search.'
          : 'No students found.'
        : total > results.length
          ? `Showing ${results.length} of ${total} students. Type a name or email to narrow the list.`
          : `${results.length} ${results.length === 1 ? 'student' : 'students'} found.`;

  return (
    <div className={`relative ${className}`}>
      <label htmlFor={inputId} className="sr-only">
        {label}
      </label>
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        autoComplete="off"
        value={open ? query : selectedLabel}
        placeholder={open ? 'Search by name or email' : allLabel}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onClick={openList}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        className={`input w-full ${value ? 'pr-9' : ''}`}
      />
      {value && (
        <button
          type="button"
          onClick={clear}
          aria-label={`Clear ${label.toLowerCase()}`}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-mentor-text-muted hover:text-mentor-text hover:bg-mentor-surface dark:hover:bg-future-elevated"
        >
          <X size={14} />
        </button>
      )}
      {open && (
        <div className="absolute left-0 right-0 mt-1.5 rounded-xl border border-mentor-border dark:border-future-border bg-white dark:bg-future-card shadow-card dark:shadow-future-card z-20 overflow-hidden min-w-[16rem]">
          <ul ref={listRef} id={listId} role="listbox" aria-label={label} className="max-h-64 overflow-y-auto py-1">
            {options.map((student, index) => {
              const optionValue = student?.id ?? '';
              const isSelected = optionValue === value;
              const isActive = index === activeIndex;
              return (
                <li
                  key={student?.id ?? '__all__'}
                  id={optionId(index)}
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(student)}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={`px-3 py-2 text-sm cursor-pointer text-mentor-text ${
                    isActive ? 'bg-mentor-surface dark:bg-future-elevated' : ''
                  } ${isSelected ? 'font-medium text-primary-600 dark:text-future-violet' : ''}`}
                >
                  {student ? (
                    <span className="flex flex-col">
                      <span>{studentFullName(student)}</span>
                      {student.email && <span className="text-xs text-mentor-text-muted">{student.email}</span>}
                    </span>
                  ) : (
                    allLabel
                  )}
                </li>
              );
            })}
          </ul>
          <p role="status" aria-live="polite" className="flex items-center gap-2 px-3 py-2 text-xs text-mentor-text-muted border-t border-mentor-border dark:border-future-border">
            {loading && <Loader2 size={12} className="animate-spin" />}
            {statusText}
          </p>
        </div>
      )}
    </div>
  );
};

export default StudentSearchCombobox;
