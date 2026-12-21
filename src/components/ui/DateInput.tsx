import { useState, useRef, useLayoutEffect } from 'react';
import { Calendar } from 'lucide-react';
import { cn } from '../../lib/utils';
import { dateDigits, formatDate, toDateISO } from '../../utils/formatDate';

interface DateInputProps {
    id?: string;
    value: string;
    onChange: (value: string) => void;
    className?: string;
    placeholder?: string;
    disabled?: boolean;
    min?: string;
    max?: string;
    required?: boolean;
}

/** Show a fixed dd/mm/yyyy while retaining the platform picker and ISO values. */
export function DateInput({ id, value, onChange, className, placeholder = 'dd/mm/yyyy', disabled, min, max, required }: DateInputProps) {
    const textRef = useRef<HTMLInputElement>(null);
    const [draft, setDraft] = useState<string | null>(null);
    const lower = toDateISO(min);
    const upper = toDateISO(max);
    const iso = toDateISO(value);
    const selected = draft === null ? iso : draft.length === 10 ? toDateISO(draft) : '';
    const error = selected && lower && selected < lower ? 'أقدم تاريخ مسموح هو ' + formatDate(lower)
        : selected && upper && selected > upper ? 'آخر تاريخ مسموح هو ' + formatDate(upper)
        : draft !== null && !selected ? 'أدخل تاريخاً صحيحاً بصيغة يوم/شهر/سنة' : '';

    useLayoutEffect(() => { textRef.current?.setCustomValidity(error); }, [error]);
    useLayoutEffect(() => { setDraft(null); }, [value]);

    const update = (next: string) => {
        setDraft(null);
        onChange(next);
    };

    const handleTextChange = (raw: string) => {
        if (!raw) return update('');
        const digits = dateDigits(raw).replace(/\D/g, '');
        const display = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 8)].filter(Boolean).join('/');
        const next = digits.length === 8 ? toDateISO(display) : '';
        if (next && (!lower || next >= lower) && (!upper || next <= upper)) {
            update(next);
        } else {
            // Partial edits must not erase a valid stored date, especially for optional profile fields.
            setDraft(display);
        }
    };

    return (
        <div className="relative flex min-w-0 items-center">
            <input
                ref={textRef}
                id={id}
                type="text"
                inputMode="numeric"
                value={draft ?? formatDate(value)}
                onChange={e => handleTextChange(e.target.value)}
                onBlur={() => {
                    if (error && draft !== null && !textRef.current?.form) setDraft(null);
                }}
                onKeyDown={e => { if (e.key === 'Escape') setDraft(null); }}
                aria-invalid={!!error}
                title={error || placeholder}
                placeholder={placeholder}
                maxLength={10}
                dir="ltr"
                className={cn(
                    'w-full bg-background border border-input rounded-lg px-3 py-2 text-sm text-foreground font-mono text-center focus:outline-none focus:ring-2 focus:ring-brand-green/30 focus:border-brand-green/50 transition-colors',
                    disabled && 'opacity-50 cursor-not-allowed bg-muted',
                    className, 'pl-8', error && 'border-red-500 focus:border-red-500'
                )}
                disabled={disabled}
                required={required}
            />
            {/* Direct native tap on iOS, including browsers without showPicker(). */}
            <Calendar aria-hidden className="pointer-events-none absolute left-2 h-4 w-4 text-muted-foreground" />
            <input
                type="date"
                aria-label="اختيار التاريخ من التقويم"
                value={iso}
                min={lower || undefined}
                max={upper || undefined}
                disabled={disabled}
                onChange={e => update(e.currentTarget.value)}
                onClick={e => {
                    try { e.currentTarget.showPicker?.(); } catch { /* Native tap still available. */ }
                }}
                className="absolute left-0 top-0 h-full w-8 cursor-pointer opacity-0 disabled:cursor-not-allowed"
            />
        </div>
    );
}
