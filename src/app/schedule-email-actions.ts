'use server';

/** Manual "email this schedule" from the Schedule screen (managers and admins). */
import { eachWeekOfInterval, endOfWeek } from 'date-fns';
import { getDb } from '@/lib/db';
import { getActor } from '@/lib/employee-permissions';
import { readTemplate } from '@/lib/file-storage';
import { loadReportDataset } from '@/lib/report-data';
import { sendSystemEmail, type MailAttachment } from '@/lib/mailer';
import { xlsxToPdf } from '@/lib/xlsx-to-pdf';
import {
    attendanceFileName, buildAttendanceData, buildAttendanceXlsx, countAttendanceSlots,
    buildWorkScheduleRows, buildWorkScheduleXlsx, workScheduleFileName, type DateSpan,
} from '@/lib/report-generators';
import { REPORT_TYPE_LABELS, escapeHtml, formatRangeLabel, isValidEmail } from '@/lib/report-schedule-utils';
import { resolveEmailPeriod, type EmailPeriod } from '@/lib/schedule-email-period';

export type ScheduleEmailInput = {
    reportType: 'workSchedule' | 'attendance';
    format: 'xlsx' | 'pdf';
    period: EmailPeriod;
    /** yyyy-MM-dd of the date shown on the Schedule screen. */
    anchor: string;
    recipients: string[];
    message?: string;
    includeDrafts?: boolean;
    /** Admins only; managers always send their own group. */
    group?: string;
};

export async function emailSchedule(input: ScheduleEmailInput): Promise<{ success: boolean; error?: string; files?: number }> {
    try {
        const actor = await getActor();
        if (actor.role !== 'manager' && actor.role !== 'admin') return { success: false, error: 'Only managers can email the schedule.' };
        const group = actor.role === 'admin' ? input.group : actor.group;
        if (!group) return { success: false, error: 'No group selected.' };
        if (!['workSchedule', 'attendance'].includes(input.reportType)) return { success: false, error: 'Unknown report.' };
        if (!['xlsx', 'pdf'].includes(input.format)) return { success: false, error: 'Unknown format.' };
        const recipients = (input.recipients || []).map(r => String(r).trim()).filter(Boolean);
        if (recipients.length === 0 || recipients.length > 30) return { success: false, error: 'Enter 1 to 30 recipients.' };
        const bad = recipients.find(r => !isValidEmail(r));
        if (bad) return { success: false, error: `Invalid email address: ${bad}` };

        const anchor = new Date(`${input.anchor}T00:00:00`);
        if (Number.isNaN(anchor.getTime())) return { success: false, error: 'Invalid date.' };
        const range = resolveEmailPeriod(input.period, anchor);
        if (!range) return { success: false, error: 'Unknown period.' };

        const isAttendance = input.reportType === 'attendance';
        const label = REPORT_TYPE_LABELS[input.reportType];
        const template = readTemplate(isAttendance ? 'attendanceSheetTemplate' : 'workScheduleTemplate');
        if (!template) return { success: false, error: `No ${label} template has been uploaded (Templates screen).` };

        const data = loadReportDataset();
        if (!data.employees.some(e => e.group === group)) return { success: false, error: `Group "${group}" has no employees.` };
        if (!input.includeDrafts) data.shifts = data.shifts.filter(s => s.status !== 'draft');

        const sheets: { name: string; content: Buffer }[] = [];
        if (isAttendance) {
            const slots = await countAttendanceSlots(template);
            const people = data.employees.filter(e => e.group === group).length;
            if (people > slots) {
                return { success: false, error: `The Attendance Sheet template has ${slots} employee rows but ${group} has ${people}. Add rows ({{employee_${slots + 1}}} onward) to the template and upload it again.` };
            }
            // The template has 7 day columns: one full Monday–Sunday sheet per week of the period.
            for (const monday of eachWeekOfInterval({ start: range.from, end: range.to }, { weekStartsOn: 1 })) {
                const week: DateSpan = { from: monday, to: endOfWeek(monday, { weekStartsOn: 1 }) };
                const content = await buildAttendanceXlsx(buildAttendanceData(data, group, week), template, week, group);
                sheets.push({ name: attendanceFileName(group, week), content });
            }
        } else {
            const content = await buildWorkScheduleXlsx(buildWorkScheduleRows(data, group, range), template, range);
            sheets.push({ name: `${group} - ${workScheduleFileName(range)}`, content });
        }

        const attachments: MailAttachment[] = [];
        for (const sheet of sheets) {
            attachments.push(input.format === 'pdf'
                ? { filename: sheet.name.replace(/\.xlsx$/, '.pdf'), content: await xlsxToPdf(sheet.content) }
                : { filename: sheet.name, content: sheet.content });
        }

        const period = formatRangeLabel(range);
        const note = input.message?.trim() ? `<p>${escapeHtml(input.message.trim()).replace(/\r?\n/g, '<br>')}</p>` : '';
        await sendSystemEmail({
            to: recipients,
            subject: `${label} — ${group} (${period})`,
            html: `${note}<p>Attached: ${label} for ${escapeHtml(group)}, ${period}.</p>`,
            attachments,
        });

        try {
            const { writeAuditLog } = await import('@/app/actions');
            await writeAuditLog({ action: 'schedule.emailed', targetType: 'group', targetId: group, targetName: group, detail: `${label} (${input.format}) ${period} to ${recipients.join(', ')}` });
        } catch { /* never block */ }
        return { success: true, files: attachments.length };
    } catch (error) {
        console.error('Schedule email failed:', error);
        return { success: false, error: (error as Error).message };
    }
}
