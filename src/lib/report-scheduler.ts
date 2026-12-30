/**
 * report-scheduler.ts — in-app runner for scheduled report emails.
 *
 * Started once per server process from src/instrumentation.ts. Every minute it looks for
 * active schedules that are due (see dueOccurrence), claims each atomically in SQLite,
 * generates the same Excel the Reports screen produces, and emails it.
 *
 * Reliability model:
 *  - Claim = UPDATE ... WHERE locked_until is stale, so two processes can't both send.
 *  - Success records last_occurrence (never sends the same day twice) and last_sent_at.
 *  - Failure records last_error and retries after RETRY_DELAY_MINUTES, max MAX_ATTEMPTS_PER_DAY.
 *  - A server that was down at send time still sends later the same day.
 *  - Time zone: REPORT_TIMEZONE (default Asia/Manila), independent of the server TZ.
 */
import { differenceInCalendarDays } from 'date-fns';
import { getDb } from '@/lib/db';
import { readTemplate } from '@/lib/file-storage';
import { loadReportDataset, listEmployeeGroups } from '@/lib/report-data';
import { sendSystemEmail, type MailAttachment } from '@/lib/mailer';
import {
    buildWorkScheduleRows, buildWorkScheduleXlsx, workScheduleFileName,
    buildAttendanceData, buildAttendanceXlsx, attendanceFileName,
    buildWorkExtensionRows, buildWorkExtensionXlsx, workExtensionFileName,
} from '@/lib/report-generators';
import {
    DEFAULT_REPORT_TIMEZONE, MAX_ATTEMPTS_PER_DAY, RETRY_DELAY_MINUTES, REPORT_TYPE_LABELS,
    SCHEDULABLE_REPORT_TYPES, dueOccurrence, escapeHtml, fillTemplate, formatRangeLabel, isValidTimeZone,
    resolveScheduleDateRange, wallClockNow, ymd, type SchedulableReportType,
} from '@/lib/report-schedule-utils';

const TICK_MS = 60_000;
const TEMPLATE_KEYS: Record<SchedulableReportType, string> = {
    workSchedule: 'workScheduleTemplate',
    attendance: 'attendanceSheetTemplate',
    workExtension: 'workExtensionTemplate',
};

export function getReportTimeZone(): string {
    const tz = process.env.REPORT_TIMEZONE || DEFAULT_REPORT_TIMEZONE;
    return isValidTimeZone(tz) ? tz : DEFAULT_REPORT_TIMEZONE;
}

type ScheduleRow = {
    id: string; name: string; report_type: string; frequency: string;
    day_of_week: number | null; day_of_month: number | null; scheduled_date: string | null;
    recipient_emails: string; subject_template: string; body_template: string;
    date_range_type: string; group_filter: string | null; is_active: number;
    send_time: string | null; last_occurrence: string | null; attempt_date: string | null;
    attempts: number | null; locked_until: string | null;
};

/** Builds the attachments + merge variables for one schedule, for the given wall-clock "now". */
export async function buildScheduleEmail(s: ScheduleRow, now: Date) {
    if (!(SCHEDULABLE_REPORT_TYPES as readonly string[]).includes(s.report_type)) {
        throw new Error(`Report type "${s.report_type}" cannot be scheduled.`);
    }
    const type = s.report_type as SchedulableReportType;
    const range = resolveScheduleDateRange(s.date_range_type, now);
    if (!range) throw new Error(`Unknown date range "${s.date_range_type}".`);

    const template = readTemplate(TEMPLATE_KEYS[type]);
    if (!template) throw new Error(`No ${REPORT_TYPE_LABELS[type]} template has been uploaded (Templates screen).`);

    const ds = loadReportDataset();
    const attachments: MailAttachment[] = [];

    if (type === 'workExtension') {
        const rows = buildWorkExtensionRows(ds, range, s.group_filter);
        attachments.push({ filename: workExtensionFileName(range), content: await buildWorkExtensionXlsx(rows, template) });
    } else {
        if (type === 'attendance') {
            const days = differenceInCalendarDays(range.to, range.from) + 1;
            if (days > 7) throw new Error('Attendance Sheet needs a weekly date range (the template has 7 day columns).');
        }
        const groups = s.group_filter ? [s.group_filter] : listEmployeeGroups(ds);
        for (const group of groups) {
            if (!ds.employees.some(e => e.group === group)) continue;
            if (type === 'workSchedule') {
                const rows = buildWorkScheduleRows(ds, group, range);
                attachments.push({ filename: `${group} - ${workScheduleFileName(range)}`, content: await buildWorkScheduleXlsx(rows, template, range) });
            } else {
                const data = buildAttendanceData(ds, group, range);
                attachments.push({ filename: attendanceFileName(group, range), content: await buildAttendanceXlsx(data, template, range, group) });
            }
        }
        if (attachments.length === 0) throw new Error(s.group_filter ? `Group "${s.group_filter}" has no employees.` : 'No employee groups found.');
    }

    const vars = {
        report_name: REPORT_TYPE_LABELS[type],
        date_range: formatRangeLabel(range),
        group: s.group_filter || 'All groups',
        schedule_name: s.name,
    };
    return { attachments, vars, range };
}

function parseRecipients(raw: string): string[] {
    let list: unknown;
    try { list = JSON.parse(raw); } catch { list = String(raw).split(/[,;\s]+/); }
    const out = (Array.isArray(list) ? list : []).map(x => String(x).trim()).filter(Boolean);
    if (out.length === 0) throw new Error('Schedule has no recipients.');
    return out;
}

async function deliver(s: ScheduleRow, now: Date) {
    const { attachments, vars } = await buildScheduleEmail(s, now);
    const bodyHtml = escapeHtml(fillTemplate(s.body_template || '', vars)).replace(/\r?\n/g, '<br>');
    await sendSystemEmail({
        to: parseRecipients(s.recipient_emails),
        subject: fillTemplate(s.subject_template || 'Automated Report: {{report_name}} ({{date_range}})', vars),
        html: bodyHtml,
        attachments,
    });
    return attachments.length;
}

/** Manual "Send now" for testing. Does not consume the schedule's real occurrence. */
export async function sendScheduleNow(id: string): Promise<{ success: boolean; error?: string; attachments?: number }> {
    try {
        const s = getDb()!.prepare('SELECT * FROM report_schedules WHERE id = ?').get(id) as ScheduleRow | undefined;
        if (!s) return { success: false, error: 'Schedule not found.' };
        const n = await deliver(s, wallClockNow(getReportTimeZone()));
        return { success: true, attachments: n };
    } catch (e) {
        return { success: false, error: (e as Error).message };
    }
}

let running = false;

/** One scheduler pass. Exported for tests and for the interval. */
export async function runDueSchedules(at: Date = new Date()): Promise<{ sent: string[]; failed: string[] }> {
    const result = { sent: [] as string[], failed: [] as string[] };
    if (running) return result;
    running = true;
    try {
        const db = getDb()!;
        const now = wallClockNow(getReportTimeZone(), at);
        const nowIso = at.toISOString();
        const rows = db.prepare('SELECT * FROM report_schedules WHERE is_active = 1').all() as ScheduleRow[];

        for (const s of rows) {
            const occurrence = dueOccurrence(s as any, now, nowIso);
            if (!occurrence) continue;

            // Atomic claim (lease of 5 min covers the send itself; stale leases are re-claimable).
            const lease = new Date(at.getTime() + 5 * 60_000).toISOString();
            const claim = db.prepare(`
                UPDATE report_schedules
                   SET locked_until = ?,
                       attempts = CASE WHEN attempt_date = ? THEN COALESCE(attempts, 0) + 1 ELSE 1 END,
                       attempt_date = ?
                 WHERE id = ? AND is_active = 1
                   AND (locked_until IS NULL OR locked_until <= ?)
                   AND (last_occurrence IS NULL OR last_occurrence <> ?)
            `).run(lease, occurrence, occurrence, s.id, nowIso, occurrence);
            if (claim.changes !== 1) continue;

            try {
                await deliver(s, now);
                db.prepare(`
                    UPDATE report_schedules
                       SET last_sent_at = ?, last_occurrence = ?, last_error = NULL, locked_until = NULL, attempts = 0,
                           is_active = CASE WHEN frequency = 'once' THEN 0 ELSE is_active END
                     WHERE id = ?
                `).run(nowIso, occurrence, s.id);
                console.log(`[report-scheduler] Sent "${s.name}" for ${occurrence}`);
                result.sent.push(s.id);
            } catch (e) {
                const msg = (e as Error).message;
                const retryAt = new Date(at.getTime() + RETRY_DELAY_MINUTES * 60_000).toISOString();
                db.prepare('UPDATE report_schedules SET last_error = ?, locked_until = ? WHERE id = ?')
                  .run(`${ymd(now)}: ${msg}`.slice(0, 500), retryAt, s.id);
                console.error(`[report-scheduler] FAILED "${s.name}" (attempt ${s.attempt_date === occurrence ? (s.attempts ?? 0) + 1 : 1}/${MAX_ATTEMPTS_PER_DAY} today): ${msg}`);
                result.failed.push(s.id);
            }
        }
    } catch (e) {
        console.error('[report-scheduler] Tick error:', (e as Error).message);
    } finally {
        running = false;
    }
    return result;
}

const G = globalThis as unknown as { __reportSchedulerTimer?: NodeJS.Timeout };

export function startReportScheduler() {
    if (G.__reportSchedulerTimer) return; // already started in this process (dev HMR / double register)
    console.log(`[report-scheduler] Started (timezone ${getReportTimeZone()}, checking every ${TICK_MS / 1000}s)`);
    const tick = () => { runDueSchedules().catch(e => console.error('[report-scheduler]', e)); };
    G.__reportSchedulerTimer = setInterval(tick, TICK_MS);
    G.__reportSchedulerTimer.unref?.();
    setTimeout(tick, 10_000).unref?.(); // catch-up shortly after boot
}
