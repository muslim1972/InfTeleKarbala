type DateValue = string | Date | null | undefined;

const baghdad = { timeZone: 'Asia/Baghdad', calendar: 'gregory', numberingSystem: 'latn' };
const dateFormatter = new Intl.DateTimeFormat('en-GB', {
    ...baghdad, year: 'numeric', month: '2-digit', day: '2-digit'
});
const weekdayFormatter = new Intl.DateTimeFormat('ar-IQ', { ...baghdad, weekday: 'long' });
const minuteFormatter = new Intl.DateTimeFormat('en-US', {
    ...baghdad, hour: '2-digit', minute: '2-digit', hour12: true
});
const secondFormatter = new Intl.DateTimeFormat('en-US', {
    ...baghdad, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
});

export function dateDigits(text: string): string {
    return text.replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15));
}

/** Civil dates have no timezone. Parse the Iraqi day-first format explicitly. */
export function toDateISO(text: string | null | undefined): string {
    if (!text) return '';
    const raw = dateDigits(text.trim());
    const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw);
    const dmy = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4}|\d{2})$/.exec(raw);
    if (!iso && !dmy) return '';
    let year = iso?.[1] ?? dmy![3];
    // Imported appointments use dd/mm/yy. Expand only for display and picker values.
    if (year.length === 2) year = (Number(year) < 50 ? '20' : '19') + year;
    const month = (iso?.[2] ?? dmy![2]).padStart(2, '0');
    const day = (iso?.[3] ?? dmy![1]).padStart(2, '0');
    const canonical = [year, month, day].join('-');
    const parsed = new Date(canonical + 'T00:00:00Z');
    return year !== '0000' && Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(canonical)
        ? canonical : '';
}

function asInstant(value: DateValue): Date | null {
    if (!value) return null;
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
    if (!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(value)) return null;
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? instant : null;
}

/** Gregorian dd/mm/yyyy, preserving unrecognised imported text for review. */
export function formatDate(value: DateValue): string {
    if (!value) return '';
    const iso = typeof value === 'string' ? toDateISO(value) : '';
    if (iso) return iso.split('-').reverse().join('/');
    const instant = asInstant(value);
    return instant ? dateFormatter.format(instant) : String(value);
}

export function formatDateWithWeekday(value: DateValue): string {
    const iso = typeof value === 'string' ? toDateISO(value) : '';
    const day = iso ? new Date(iso + 'T00:00:00Z') : asInstant(value);
    return day ? weekdayFormatter.format(day) + '، ' + dateFormatter.format(day) : formatDate(value);
}

export function formatDateTime(value: DateValue, seconds = false): string {
    const instant = asInstant(value);
    if (!instant) return formatDate(value);
    const clock = seconds ? secondFormatter : minuteFormatter;
    return dateFormatter.format(instant) + ' ' + clock.format(instant);
}
