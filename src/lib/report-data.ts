/**
 * report-data.ts — loads the data the report generators need straight from SQLite,
 * with no user session (used by the scheduled-report runner).
 *
 * Mirrors the row→object mapping in getData() (db-actions.ts) for the five datasets
 * reports use. Dates are parsed as LOCAL midnight exactly like getData does, so a
 * scheduled report matches what the Reports screen produces.
 * Large binary columns (avatar, signature, pdf) are never loaded.
 */
import { getDb } from '@/lib/db';
import type { ReportDataset } from '@/lib/report-generators';

function parseLocalDate(dateStr: string | null | undefined): Date {
    if (!dateStr) return new Date();
    if (dateStr.includes('T') || dateStr.includes(' ')) return new Date(dateStr);
    return new Date(dateStr + 'T00:00:00');
}

export function loadReportDataset(): ReportDataset {
    const db = getDb()!;

    const employees = db.prepare(`
        SELECT id, employeeNumber, firstName, lastName, middleInitial, email, phone,
               position, role, "group", defaultShiftTemplateId, department, employeeClassification
        FROM employees
    `).all() as any[];

    const shifts = (db.prepare('SELECT * FROM shifts').all() as any[]).map(s => ({
        ...s,
        date: parseLocalDate(s.date),
        isDayOff: s.isDayOff === 1,
        isHolidayOff: s.isHolidayOff === 1,
        isUnpaidBreak: s.isUnpaidBreak === 1,
    }));

    const leave = (db.prepare(`
        SELECT id, employeeId, type, startDate, endDate, isAllDay, startTime, endTime, status, reason,
               originalShiftDate, originalStartTime, originalEndTime
        FROM leave
    `).all() as any[]).map(l => ({
        ...l,
        startDate: parseLocalDate(l.startDate),
        endDate: parseLocalDate(l.endDate),
        isAllDay: l.isAllDay === 1,
        originalShiftDate: l.originalShiftDate ? parseLocalDate(l.originalShiftDate) : undefined,
    }));

    const holidays = (db.prepare('SELECT * FROM holidays').all() as any[]).map(h => ({
        ...h,
        date: parseLocalDate(h.date),
        groupName: h.groupName ?? null,
    }));

    const shiftTemplates = (db.prepare('SELECT * FROM shift_templates').all() as any[]).map(t => ({
        ...t,
        isUnpaidBreak: t.isUnpaidBreak === 1,
    }));

    return { employees, shifts, leave, holidays, shiftTemplates } as unknown as ReportDataset;
}

/** Distinct, non-empty employee groups (used when a schedule targets "all groups"). */
export function listEmployeeGroups(ds: ReportDataset): string[] {
    return [...new Set(ds.employees.map(e => e.group).filter((g): g is string => !!g))].sort();
}
