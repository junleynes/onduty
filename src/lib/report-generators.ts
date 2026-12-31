/**
 * report-generators.ts — builds the formatted Excel reports (Work Schedule,
 * Attendance Sheet, Work Extension Summary).
 *
 * Pure functions: no React, no toasts, no database. They are used by BOTH the
 * Reports screen (browser, manual download/email) and the scheduled-report
 * runner (server), so a scheduled email is byte-for-byte the same report a
 * person would download by hand. Errors are thrown; callers decide how to show them.
 *
 * Do not add 'use client' / 'use server' here — it is imported from both sides.
 */
import * as ExcelJS from 'exceljs';
import {
    format, eachDayOfInterval, isSameDay, getDate, parse, isWithinInterval,
    startOfDay, addDays,
} from 'date-fns';
import type { Employee, Shift, Leave, Holiday } from '@/types';
import type { ShiftTemplate } from '@/components/shift-editor';

export type DateSpan = { from: Date; to: Date };

export type ReportDataset = {
    employees: Employee[];
    shifts: Shift[];
    leave: Leave[];
    holidays: Holiday[];
    shiftTemplates: ShiftTemplate[];
};

export type ReportData = {
    headers: string[];
    rows: (string | number)[][];
};

export type WorkScheduleRowData = {
    employee_name: string;
    date: string;
    day_status: string;
    schedule_start: string;
    schedule_end: string;
    unpaidbreak_start: string;
    unpaidbreak_end: string;
    paidbreak_start: string;
    paidbreak_end: string;
    /** Leave type or "HOLIDAY" on days not worked. Not used by the Excel template. */
    absence?: string;
};

export type WorkExtensionRowData = {
    employee_name: string;
    work_sched_date: string;
    start_time: string;
    end_time: string;
    date_of_work_extended: string;
    extended_start_time: string;
    extended_end_time: string;
    total_hours_extended: string | number;
    reason: string;
};

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const tryParseExcelNumber = (val: any) => {
    if (typeof val !== 'string') return val;
    const trimmed = val.trim();
    if (trimmed === '') return val;
    if (/^-?\d*\.?\d+$/.test(trimmed)) {
        const num = Number(trimmed);
        if (!isNaN(num)) return num;
    }
    return val;
};

const fullName = (e: Employee) => [e.firstName, e.middleInitial, e.lastName].filter(Boolean).join(' ');

// ── Shared helpers ────────────────────────────────────────────────────────────

function getScheduleFromTemplate(template: ShiftTemplate | undefined) {
    if (!template) {
        return { schedule_start: '', schedule_end: '', unpaidbreak_start: '', unpaidbreak_end: '', paidbreak_start: '', paidbreak_end: '' };
    }
    return {
        schedule_start: template.startTime,
        schedule_end: template.endTime,
        unpaidbreak_start: template.isUnpaidBreak ? template.breakStartTime || '' : '',
        unpaidbreak_end: template.isUnpaidBreak ? template.breakEndTime || '' : '',
        paidbreak_start: !template.isUnpaidBreak ? template.breakStartTime || '' : '',
        paidbreak_end: !template.isUnpaidBreak ? template.breakEndTime || '' : '',
    };
}

function getDefaultShiftTemplate(ds: ReportDataset, employee: Employee): ShiftTemplate | undefined {
    const { shifts, shiftTemplates } = ds;
    // 1. Explicit default set by manager in Edit User
    if (employee.defaultShiftTemplateId) {
        const explicit = shiftTemplates.find(t => t.id === employee.defaultShiftTemplateId);
        if (explicit) return explicit;
    }

    // 2. Fallback: most frequent actual shift pattern for this employee
    const empShifts = shifts.filter(s => s.employeeId === employee.id && !s.isDayOff && !s.isHolidayOff);

    if (empShifts.length > 0) {
        const counts = empShifts.reduce((acc, s) => {
            const key = `${s.startTime}-${s.endTime}`;
            acc[key] = (acc[key] || 0) + 1;
            return acc;
        }, {} as Record<string, number>);

        const mostFrequentKey = Object.keys(counts).reduce((a, b) => counts[a] > counts[b] ? a : b);
        const [start, end] = mostFrequentKey.split('-');
        const matchedTemplate = shiftTemplates.find(t => t.startTime === start && t.endTime === end);
        if (matchedTemplate) return matchedTemplate;
    }

    // 3. Last resort: role-based name guess
    const isMgr = employee.role === 'manager' || employee.role === 'admin';
    const preferredName = isMgr ? 'manager shift' : 'mid shift';
    const preferred = shiftTemplates.find(t => t.name.toLowerCase().includes(preferredName));
    return preferred || shiftTemplates[0];
}

function findDataForDay(ds: ReportDataset, day: Date, employee: Employee) {
    const normalizedDay = startOfDay(day);
    const shiftOnDay = ds.shifts.find(s => s.employeeId === employee.id && isSameDay(new Date(s.date), normalizedDay));
    const holidayOnDay = ds.holidays.find(h => isSameDay(new Date(h.date), normalizedDay));
    const leaveOnDay = ds.leave.find(l => {
        if (l.employeeId !== employee.id) return false;
        if (l.status !== 'approved' && l.status !== 'processed') return false;
        if (l.type === 'Work Extension') return false;
        const leaveStart = l.startDate ? startOfDay(new Date(l.startDate)) : null;
        const leaveEnd = l.endDate ? startOfDay(new Date(l.endDate)) : null;
        if (!leaveStart || !leaveEnd) return false;
        return isWithinInterval(normalizedDay, { start: leaveStart, end: leaveEnd });
    });

    return { shift: shiftOnDay, leave: leaveOnDay, holiday: holidayOnDay };
}

async function loadTemplateWorkbook(templateBase64: string): Promise<ExcelJS.Workbook> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(templateBase64, 'base64') as any);
    return workbook;
}

// ── Work Schedule ─────────────────────────────────────────────────────────────

export function buildWorkScheduleRows(ds: ReportDataset, group: string | null | undefined, range: DateSpan): WorkScheduleRowData[] {
    const groupEmployees = ds.employees
        .filter(e => e.group === group)
        .sort((a, b) => {
            const lastNameComp = a.lastName.localeCompare(b.lastName);
            if (lastNameComp !== 0) return lastNameComp;
            return a.firstName.localeCompare(b.firstName);
        });

    const daysInInterval = eachDayOfInterval({ start: range.from, end: range.to });
    const rows: WorkScheduleRowData[] = [];

    groupEmployees.forEach((employee) => {
        daysInInterval.forEach(day => {
            const dayData = findDataForDay(ds, day, employee);
            const defaultTemplate = getDefaultShiftTemplate(ds, employee);
            const templateSched = getScheduleFromTemplate(defaultTemplate);

            let schedule_start = '';
            let schedule_end = '';
            let unpaidbreak_start = '';
            let unpaidbreak_end = '';
            let paidbreak_start = '';
            let paidbreak_end = '';
            let day_status = '';
            let absence: string | undefined;

            if (dayData.shift && !dayData.shift.isDayOff && !dayData.shift.isHolidayOff) {
                const label = dayData.shift.label?.toUpperCase() || '';
                if (label === 'WFH' || label === 'WORK FROM HOME') {
                    day_status = 'WFH';
                }
                schedule_start = dayData.shift.startTime;
                schedule_end = dayData.shift.endTime;
                unpaidbreak_start = dayData.shift.isUnpaidBreak ? dayData.shift.breakStartTime || '' : '';
                unpaidbreak_end = dayData.shift.isUnpaidBreak ? dayData.shift.breakEndTime || '' : '';
                paidbreak_start = !dayData.shift.isUnpaidBreak ? dayData.shift.breakStartTime || '' : '';
                paidbreak_end = !dayData.shift.isUnpaidBreak ? dayData.shift.breakEndTime || '' : '';
            } else if (dayData.holiday || dayData.shift?.isHolidayOff) {
                day_status = ''; // Blank for holidays
                absence = dayData.leave ? dayData.leave.type.toUpperCase() : 'HOLIDAY';
                schedule_start = templateSched.schedule_start;
                schedule_end = templateSched.schedule_end;
                unpaidbreak_start = templateSched.unpaidbreak_start;
                unpaidbreak_end = templateSched.unpaidbreak_end;
                paidbreak_start = templateSched.paidbreak_start;
                paidbreak_end = templateSched.paidbreak_end;
            } else if (dayData.leave) {
                day_status = '';
                absence = dayData.leave.type.toUpperCase();
                schedule_start = templateSched.schedule_start;
                schedule_end = templateSched.schedule_end;
                unpaidbreak_start = templateSched.unpaidbreak_start;
                unpaidbreak_end = templateSched.unpaidbreak_end;
                paidbreak_start = templateSched.paidbreak_start;
                paidbreak_end = templateSched.paidbreak_end;
            } else {
                day_status = 'FREE';
            }

            rows.push({
                employee_name: `${employee.lastName}, ${employee.firstName} ${employee.middleInitial || ''}`.toUpperCase(),
                date: format(day, 'MM/dd/yyyy'),
                day_status,
                schedule_start,
                schedule_end,
                unpaidbreak_start,
                unpaidbreak_end,
                paidbreak_start,
                paidbreak_end,
                absence,
            });
        });
    });

    return rows;
}

export async function buildWorkScheduleXlsx(data: WorkScheduleRowData[], templateBase64: string, range: DateSpan): Promise<Buffer> {
    const workbook = await loadTemplateWorkbook(templateBase64);
    const worksheet = workbook.worksheets[0];
    if (!worksheet) throw new Error('Template worksheet not found.');

    worksheet.eachRow({ includeEmpty: true }, (row) => {
        row.eachCell({ includeEmpty: true }, (cell) => {
            if (cell.value && typeof cell.value === 'string') {
                let cellText = cell.value;
                cellText = cellText.replace(/{{start_date}}/g, format(range.from, 'MM/dd/yyyy'));
                cellText = cellText.replace(/{{end_date}}/g, format(range.to, 'MM/dd/yyyy'));
                cell.value = cellText;
            }
        });
    });

    let templateRowNumber = -1;
    worksheet.eachRow({ includeEmpty: true }, (row, rowNum) => {
        row.eachCell({ includeEmpty: true }, (cell) => {
            if (typeof cell.value === 'string' && cell.value.includes('{{employee_name}}')) {
                templateRowNumber = rowNum;
            }
        });
    });

    if (templateRowNumber === -1) {
        throw new Error('No template row with `{{employee_name}}` placeholder found in the template.');
    }

    const templateRow = worksheet.getRow(templateRowNumber);
    const templateStyles = new Map<number, Partial<ExcelJS.Style>>();
    templateRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        templateStyles.set(colNumber, { ...cell.style });
    });

    const placeholderMap: { [key: string]: keyof WorkScheduleRowData } = {
        '{{employee_name}}': 'employee_name',
        '{{date}}': 'date',
        '{{day_status}}': 'day_status',
        '{{schedule_start}}': 'schedule_start',
        '{{schedule_end}}': 'schedule_end',
        '{{unpaidbreak_start}}': 'unpaidbreak_start',
        '{{unpaidbreak_end}}': 'unpaidbreak_end',
        '{{paidbreak_start}}': 'paidbreak_start',
        '{{paidbreak_end}}': 'paidbreak_end',
    };

    const sortedData = [...data].sort((a, b) => {
        const nameComp = a.employee_name.localeCompare(b.employee_name);
        if (nameComp !== 0) return nameComp;
        return new Date(a.date).getTime() - new Date(b.date).getTime();
    });

    sortedData.forEach((rowData, index) => {
        const newRow = worksheet.insertRow(templateRowNumber + index + 1, {});
        templateRow.eachCell({ includeEmpty: true }, (templateCell, colNumber) => {
            const newCell = newRow.getCell(colNumber);
            let templateValue = templateCell.text;

            for (const placeholder in placeholderMap) {
                if (templateValue.includes(placeholder)) {
                    templateValue = templateValue.replace(placeholder, rowData[placeholderMap[placeholder as keyof typeof placeholderMap]]);
                }
            }

            newCell.value = tryParseExcelNumber(templateValue);
            newCell.style = templateStyles.get(colNumber) || {};
        });
    });

    worksheet.spliceRows(templateRowNumber, 1);

    return Buffer.from(await workbook.xlsx.writeBuffer());
}

export const workScheduleFileName = (range: DateSpan) =>
    `Regular Work Schedule - ${format(range.from, 'MM-dd-yyyy')} to ${format(range.to, 'MM-dd-yyyy')}.xlsx`;

// ── Attendance Sheet ──────────────────────────────────────────────────────────

export function buildAttendanceData(ds: ReportDataset, group: string | null | undefined, range: DateSpan): ReportData {
    const groupEmployees = ds.employees.filter(e => e.group === group);
    const displayedDays = eachDayOfInterval({ start: range.from, end: range.to });

    const headers = ['Employee Name', 'Group', 'Position', ...displayedDays.map(d => format(d, 'EEE, MMM d'))];
    const rows: (string | number)[][] = [];

    groupEmployees.forEach(employee => {
        const row: (string | number)[] = [
            `${employee.lastName}, ${employee.firstName} ${employee.middleInitial || ''}`.toUpperCase(),
            employee.group || '',
            employee.position || '',
        ];

        displayedDays.forEach(day => {
            const dayData = findDataForDay(ds, day, employee);
            let scheduleCode = '';

            // Hierarchy: Leave > OFF (explicit) > Working Shifts > Holiday > default OFF
            // Note: isDayOff beats holiday — if a shift is already marked OFF, keep it OFF
            if (dayData.leave) {
                scheduleCode = dayData.leave.type.toUpperCase();
            } else if (dayData.shift?.isDayOff) {
                scheduleCode = 'OFF';
            } else if (dayData.shift && !dayData.shift.isHolidayOff) {
                const label = dayData.shift.label?.toUpperCase() || '';
                if (label === 'WFH' || label === 'WORK FROM HOME') {
                    scheduleCode = 'WFH';
                } else if (label.includes('10H')) {
                    scheduleCode = 'SKE-10';
                } else {
                    scheduleCode = 'SKE';
                }
            } else if (dayData.holiday || dayData.shift?.isHolidayOff) {
                scheduleCode = 'HOL OFF';
            } else {
                scheduleCode = 'OFF';
            }

            row.push(scheduleCode);
        });
        rows.push(row);
    });

    return { headers, rows };
}

export async function buildAttendanceXlsx(data: ReportData, templateBase64: string, range: DateSpan, group: string | null | undefined): Promise<Buffer> {
    const workbook = await loadTemplateWorkbook(templateBase64);
    const worksheet = workbook.worksheets[0];
    if (!worksheet) throw new Error('Template worksheet not found.');

    const displayedDays = eachDayOfInterval({ start: range.from, end: range.to });

    worksheet.eachRow((row) => {
        row.eachCell((cell) => {
            if (cell.value && typeof cell.value === 'string') {
                let cellText = cell.value;
                if (cellText.includes('{{month}}')) {
                    cell.value = cellText.replace('{{month}}', format(range.from, 'MMMM').toUpperCase());
                }
                if (cellText.includes('{{group}}')) {
                    cell.value = cellText.replace('{{group}}', group || '');
                }
                for (let i = 0; i < 7 && i < displayedDays.length; i++) {
                    if (cellText.includes(`{{day_${i + 1}}}`) && displayedDays[i]) {
                        cell.value = tryParseExcelNumber(cellText.replace(`{{day_${i + 1}}}`, String(getDate(displayedDays[i]))));
                    }
                }
            }
        });
    });

    for (let i = 0; i < data.rows.length; i++) {
        const employeeDataRow = data.rows[i];
        const employeeIndex = i + 1;

        worksheet.eachRow((row) => {
            row.eachCell((cell) => {
                if (cell.value && typeof cell.value === 'string') {
                    let cellText = cell.value;

                    if (cellText.includes(`{{employee_${employeeIndex}}}`)) {
                        cell.value = cellText.replace(`{{employee_${employeeIndex}}}`, String(employeeDataRow[0]));
                    }
                    if (cellText.includes(`{{group_${employeeIndex}}}`)) {
                        cell.value = cellText.replace(`{{group_${employeeIndex}}}`, String(employeeDataRow[1]));
                    }
                    if (cellText.includes(`{{position_${employeeIndex}}}`)) {
                        cell.value = cellText.replace(`{{position_${employeeIndex}}}`, String(employeeDataRow[2]));
                    }

                    for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
                        if (cellText.includes(`{{schedule_${employeeIndex}_${dayIndex + 1}}}`)) {
                            const scheduleCode = String(employeeDataRow[3 + dayIndex]);
                            cell.value = tryParseExcelNumber(cellText.replace(`{{schedule_${employeeIndex}_${dayIndex + 1}}}`, scheduleCode));
                        }
                    }
                }
            });
        });
    }

    // Blank the rows the template has but this group does not use.
    worksheet.eachRow((row) => {
        row.eachCell((cell) => {
            if (typeof cell.value === 'string') {
                const cleaned = cell.value.replace(/{{(employee|group|position|schedule)_\d+(_\d+)?}}/g, '');
                if (cleaned !== cell.value) cell.value = cleaned;
            }
        });
    });

    return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** Number of employee rows ({{employee_N}}) an attendance template provides. */
export async function countAttendanceSlots(templateBase64: string): Promise<number> {
    const workbook = await loadTemplateWorkbook(templateBase64);
    let slots = 0;
    workbook.worksheets[0]?.eachRow(row => row.eachCell(cell => {
        for (const m of String(cell.value ?? '').matchAll(/{{employee_(\d+)}}/g)) slots = Math.max(slots, Number(m[1]));
    }));
    return slots;
}

export const attendanceFileName = (group: string | null | undefined, range: DateSpan) =>
    `${group} Attendance Sheet - ${format(range.from, 'yyyy-MM-dd')} to ${format(range.to, 'yyyy-MM-dd')}.xlsx`;

// ── Work Extension Summary ────────────────────────────────────────────────────

export function buildWorkExtensionRows(ds: ReportDataset, range: DateSpan, group?: string | null): WorkExtensionRowData[] {
    const extensionRequests = ds.leave.filter(l =>
        l.type === 'Work Extension' &&
        (l.status === 'approved' || l.status === 'processed') &&
        l.originalShiftDate &&
        isWithinInterval(startOfDay(new Date(l.originalShiftDate)), { start: range.from, end: range.to })
    );

    const data: WorkExtensionRowData[] = extensionRequests
        .filter(req => !group || ds.employees.find(e => e.id === req.employeeId)?.group === group)
        .map(req => {
            const employee = ds.employees.find(e => e.id === req.employeeId);

            let totalHours: string | number = '0.00';
            if (req.startTime && req.endTime) {
                const start = parse(req.startTime, 'HH:mm', new Date(req.startDate));
                let end = parse(req.endTime, 'HH:mm', new Date(req.startDate));
                if (end < start) {
                    end = addDays(end, 1);
                }
                const diff = (end.getTime() - start.getTime()) / (1000 * 60 * 60);
                totalHours = Number(diff.toFixed(2));
            }

            return {
                employee_name: employee ? fullName(employee) : 'Unknown',
                work_sched_date: req.originalShiftDate ? format(new Date(req.originalShiftDate), 'MM/dd/yyyy') : '',
                start_time: req.originalStartTime || '',
                end_time: req.originalEndTime || '',
                date_of_work_extended: req.startDate ? format(new Date(req.startDate), 'MM/dd/yyyy') : '',
                extended_start_time: req.startTime || '',
                extended_end_time: req.endTime || '',
                total_hours_extended: totalHours,
                reason: req.reason || '',
            };
        });

    return data.sort((a, b) => new Date(a.work_sched_date).getTime() - new Date(b.work_sched_date).getTime());
}

export async function buildWorkExtensionXlsx(data: WorkExtensionRowData[], templateBase64: string): Promise<Buffer> {
    const workbook = await loadTemplateWorkbook(templateBase64);
    const worksheet = workbook.worksheets[0];
    if (!worksheet) throw new Error('Template worksheet not found.');

    let templateRowNumber = -1;
    worksheet.eachRow((row, rowNumber) => {
        if (templateRowNumber !== -1) return;
        row.eachCell((cell) => {
            if (typeof cell.value === 'string' && cell.value.includes('{{employee_name}}')) {
                templateRowNumber = rowNumber;
            }
        });
    });

    if (templateRowNumber === -1) {
        throw new Error('No template row with `{{employee_name}}` placeholder found in the template.');
    }

    const templateRow = worksheet.getRow(templateRowNumber);
    const templateCellValues = new Map<number, any>();
    const templateCellStyles = new Map<number, Partial<ExcelJS.Style>>();
    templateRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        templateCellValues.set(colNumber, cell.value);
        templateCellStyles.set(colNumber, { ...cell.style });
    });

    data.forEach((rowData, index) => {
        const newRow = worksheet.insertRow(templateRowNumber + index + 1, {});
        templateCellValues.forEach((templateValue, colNumber) => {
            let finalValue = templateValue;
            if (typeof templateValue === 'string') {
                finalValue = templateValue
                    .replace('{{employee_name}}', rowData.employee_name)
                    .replace('{{work_sched_date}}', rowData.work_sched_date)
                    .replace('{{start_time}}', rowData.start_time)
                    .replace('{{end_time}}', rowData.end_time)
                    .replace('{{date_of_work_extended}}', rowData.date_of_work_extended)
                    .replace('{{extended_start_time}}', rowData.extended_start_time)
                    .replace('{{extended_end_time}}', rowData.extended_end_time)
                    .replace('{{total_hours_extended}}', String(rowData.total_hours_extended))
                    .replace('{{reason}}', rowData.reason);
            }
            const cell = newRow.getCell(colNumber);
            cell.value = tryParseExcelNumber(finalValue);
            cell.style = templateCellStyles.get(colNumber) || {};
        });
    });

    worksheet.spliceRows(templateRowNumber, 1);

    return Buffer.from(await workbook.xlsx.writeBuffer());
}

export const workExtensionFileName = (range: DateSpan) =>
    `Work Extension Summary - ${format(range.from, 'yyyy-MM-dd')} to ${format(range.to, 'yyyy-MM-dd')}.xlsx`;
