/**
 * report-schedule-utils.ts — pure helpers for scheduled reports (no DB, no I/O).
 * Shared by the scheduler (server) and the schedule manager UI (client).
 *
 * All "when" decisions are made in one business time zone (env REPORT_TIMEZONE,
 * default Asia/Manila) regardless of the server's own TZ, via a "wall clock"
 * Date: a Date whose *local* fields equal the business-zone wall-clock time.
 */
import {
    startOfWeek, endOfWeek, startOfMonth, endOfMonth, subWeeks, subMonths, getDaysInMonth, format,
} from 'date-fns';

export const DEFAULT_REPORT_TIMEZONE = 'Asia/Manila';
export const DEFAULT_SEND_TIME = '06:00';
export const MAX_ATTEMPTS_PER_DAY = 3;
export const RETRY_DELAY_MINUTES = 10;

export const SCHEDULABLE_REPORT_TYPES = ['workSchedule', 'attendance', 'workExtension'] as const;
export type SchedulableReportType = typeof SCHEDULABLE_REPORT_TYPES[number];

export const REPORT_TYPE_LABELS: Record<SchedulableReportType, string> = {
    workSchedule: 'Regular Work Schedule',
    attendance: 'Attendance Sheet',
    workExtension: 'Work Extension Summary',
};

/** Wall-clock "now" in the given IANA zone, as a Date whose local fields match that zone. */
export function wallClockNow(timeZone: string = DEFAULT_REPORT_TIMEZONE, at: Date = new Date()): Date {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(at);
    const get = (t: string) => Number(parts.find(p => p.type === t)!.value);
    return new Date(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
}

export const ymd = (d: Date) => format(d, 'yyyy-MM-dd');
export const hhmm = (d: Date) => format(d, 'HH:mm');

export function isValidTimeZone(tz: string): boolean {
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

export function isValidSendTime(t: unknown): t is string {
    return typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
}

export function isValidEmail(e: string): boolean {
    return /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(e);
}

/** Resolves a date_range_type into a concrete { from, to } relative to `today` (a wall-clock date). */
export function resolveScheduleDateRange(type: string, today: Date = new Date()): { from: Date; to: Date } | null {
    switch (type) {
        case 'current-week':
            return { from: startOfWeek(today, { weekStartsOn: 1 }), to: endOfWeek(today, { weekStartsOn: 1 }) };
        case 'previous-week': {
            const prev = subWeeks(today, 1);
            return { from: startOfWeek(prev, { weekStartsOn: 1 }), to: endOfWeek(prev, { weekStartsOn: 1 }) };
        }
        case 'current-month':
            return { from: startOfMonth(today), to: endOfMonth(today) };
        case 'previous-month': {
            const prev = subMonths(today, 1);
            return { from: startOfMonth(prev), to: endOfMonth(prev) };
        }
        case 'semi-monthly': {
            if (today.getDate() <= 15) {
                return { from: startOfMonth(today), to: new Date(today.getFullYear(), today.getMonth(), 15) };
            }
            return { from: new Date(today.getFullYear(), today.getMonth(), 16), to: endOfMonth(today) };
        }
        default: return null;
    }
}

export type ScheduleTiming = {
    frequency: string;
    day_of_week: number | null;
    day_of_month: number | null;
    scheduled_date: string | null;
    send_time: string | null;
    is_active: number;
    last_occurrence: string | null;
    attempt_date: string | null;
    attempts: number | null;
    locked_until: string | null;
};

/**
 * Returns the occurrence date (YYYY-MM-DD, business zone) this schedule should fire for
 * right now, or null if it is not due.
 *
 * - Fires at/after send_time on a matching day, once per occurrence (last_occurrence).
 * - If the server was down at send time it still fires later the same day (catch-up).
 * - Monthly day_of_month is clamped to the month length (31 → Feb 28/29).
 * - 'once' fires on scheduled_date, or later if it was missed and never sent.
 * - Failed attempts retry after RETRY_DELAY_MINUTES, up to MAX_ATTEMPTS_PER_DAY per day.
 */
export function dueOccurrence(s: ScheduleTiming, now: Date, nowUtcIso: string = new Date().toISOString()): string | null {
    if (!s.is_active) return null;
    const today = ymd(now);
    const sendTime = isValidSendTime(s.send_time) ? s.send_time : DEFAULT_SEND_TIME;
    if (hhmm(now) < sendTime) return null;

    let dayMatches = false;
    switch (s.frequency) {
        case 'daily': dayMatches = true; break;
        case 'weekly': dayMatches = s.day_of_week != null && now.getDay() === s.day_of_week; break;
        case 'monthly': {
            if (s.day_of_month == null) break;
            dayMatches = now.getDate() === Math.min(s.day_of_month, getDaysInMonth(now));
            break;
        }
        case 'once':
            dayMatches = !!s.scheduled_date && s.scheduled_date.slice(0, 10) <= today && !s.last_occurrence;
            break;
        default: return null;
    }
    if (!dayMatches) return null;

    const occurrence = s.frequency === 'once' ? s.scheduled_date!.slice(0, 10) : today;
    if (s.last_occurrence === occurrence) return null;
    if (s.attempt_date === occurrence && (s.attempts ?? 0) >= MAX_ATTEMPTS_PER_DAY) return null;
    if (s.locked_until && s.locked_until > nowUtcIso) return null;
    return occurrence;
}

/** Fills {{report_name}}, {{date_range}}, {{group}} in subject/body templates. */
export function fillTemplate(tpl: string, vars: Record<string, string>): string {
    return tpl.replace(/{{\s*(\w+)\s*}}/g, (m, k) => (k in vars ? vars[k] : m));
}

export const formatRangeLabel = (r: { from: Date; to: Date }) =>
    `${format(r.from, 'MMM d, yyyy')} – ${format(r.to, 'MMM d, yyyy')}`;

export const escapeHtml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
