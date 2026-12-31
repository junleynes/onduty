/**
 * schedule-pdf.ts — server only. Plain table PDFs of the schedule, drawn with pdf-lib.
 * Uses the same row data as the Excel reports, but not the Excel templates.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { format } from 'date-fns';
import type { ReportData, WorkScheduleRowData } from '@/lib/report-generators';

const PAGE = { width: 842, height: 595 }; // A4 landscape, points
const MARGIN = 28;
const INK = rgb(0.1, 0.1, 0.12), LINE = rgb(0.72, 0.74, 0.78), HEAD = rgb(0.86, 0.9, 0.97), BAND = rgb(0.96, 0.97, 0.98);

type Column = { title: string; width: number; align?: 'left' | 'center' };
type Row = { cells: string[]; shaded?: boolean };

/** The built-in fonts only cover Latin text; anything else becomes "?" instead of failing. */
function printable(font: PDFFont) {
    const known = new Set(font.getCharacterSet());
    return (s: string) => Array.from(s).map(c => (known.has(c.codePointAt(0)!) ? c : '?')).join('');
}

/** Word-wraps into at most two lines, shrinking the text before cutting it off. */
function fit(text: string, font: PDFFont, width: number): { lines: string[]; size: number } {
    for (let size = 8; size >= 5; size -= 0.5) {
        const lines: string[] = [];
        for (const word of text.split(/\s+/).filter(Boolean)) {
            const joined = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
            if (lines.length && font.widthOfTextAtSize(joined, size) <= width) lines[lines.length - 1] = joined;
            else lines.push(word);
        }
        if (lines.length <= 2 && lines.every(l => font.widthOfTextAtSize(l, size) <= width)) return { lines, size };
    }
    let cut = text;
    while (cut && font.widthOfTextAtSize(`${cut}…`, 5) > width) cut = cut.slice(0, -1);
    return { lines: [`${cut}…`], size: 5 };
}

async function drawTable(title: string, subtitle: string, columns: Column[], rows: Row[]): Promise<Buffer> {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const safe = printable(font);
    const scale = (PAGE.width - MARGIN * 2) / columns.reduce((sum, c) => sum + c.width, 0);
    const widths = columns.map(c => c.width * scale);
    const ROW = 20;
    let page!: PDFPage;
    let y = 0;

    const drawRow = (cells: string[], f: PDFFont, fill?: ReturnType<typeof rgb>) => {
        let x = MARGIN;
        cells.forEach((value, i) => {
            const w = widths[i];
            page.drawRectangle({ x, y: y - ROW, width: w, height: ROW, color: fill, borderColor: LINE, borderWidth: 0.5 });
            const { lines, size } = fit(safe(value), f, w - 4);
            const top = y - ROW / 2 + (lines.length * size) / 2 - size + 1.2;
            lines.forEach((line, n) => {
                const tx = columns[i].align === 'left' ? x + 2 : x + (w - f.widthOfTextAtSize(line, size)) / 2;
                page.drawText(line, { x: tx, y: top - n * size, size, font: f, color: INK });
            });
            x += w;
        });
        y -= ROW;
    };

    const newPage = () => {
        page = doc.addPage([PAGE.width, PAGE.height]);
        y = PAGE.height - MARGIN;
        page.drawText(safe(title), { x: MARGIN, y: y - 12, size: 14, font: bold, color: INK });
        page.drawText(safe(subtitle), { x: MARGIN, y: y - 28, size: 9, font, color: INK });
        y -= 40;
        drawRow(columns.map(c => c.title), bold, HEAD);
    };

    newPage();
    for (const row of rows) {
        if (y - ROW < MARGIN + 14) newPage();
        drawRow(row.cells, font, row.shaded ? BAND : undefined);
    }
    const pages = doc.getPages();
    pages.forEach((p, i) => p.drawText(`Page ${i + 1} of ${pages.length}`, { x: PAGE.width - MARGIN - 60, y: 14, size: 7, font, color: INK }));
    return Buffer.from(await doc.save());
}

const span = (a: string, b: string) => (a && b ? `${a} - ${b}` : a || b);

export function workSchedulePdf(rows: WorkScheduleRowData[], group: string, period: string): Promise<Buffer> {
    let person = '', shaded = true;
    const body = rows.map(r => {
        if (r.employee_name !== person) { person = r.employee_name; shaded = !shaded; }
        const day = new Date(r.date);
        // For readers: a leave or holiday shows as such, without the default shift hours the Excel form prints.
        const hours = r.absence
            ? ['', '', '', '']
            : [r.schedule_start, r.schedule_end, span(r.unpaidbreak_start, r.unpaidbreak_end), span(r.paidbreak_start, r.paidbreak_end)];
        return { shaded, cells: [r.employee_name, format(day, 'EEE, MMM d'), r.absence || r.day_status, ...hours] };
    });
    return drawTable('Work Schedule', `${group}  |  ${period}`, [
        { title: 'Employee', width: 180, align: 'left' }, { title: 'Date', width: 80 }, { title: 'Status', width: 100 },
        { title: 'Start', width: 55 }, { title: 'End', width: 55 }, { title: 'Unpaid break', width: 85 }, { title: 'Paid break', width: 85 },
    ], body);
}

/** data comes from buildAttendanceData: [name, group, position, ...one code per day]. */
export function attendancePdf(data: ReportData, days: Date[], group: string, period: string): Promise<Buffer> {
    const dayWidth = days.length > 7 ? 40 : 70;
    return drawTable('Attendance Sheet', `${group}  |  ${period}`, [
        { title: 'Employee', width: 115, align: 'left' }, { title: 'Position', width: 60, align: 'left' },
        ...days.map(d => ({ title: format(d, 'EEE d'), width: dayWidth })),
    ], data.rows.map((r, i) => ({ shaded: i % 2 === 1, cells: [String(r[0]), String(r[2]), ...r.slice(3).map(String)] })));
}
