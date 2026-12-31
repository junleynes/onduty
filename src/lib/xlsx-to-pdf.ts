/**
 * xlsx-to-pdf.ts — server only. Converts a generated report to PDF with LibreOffice,
 * so the PDF keeps the uploaded template's layout.
 * Needs LibreOffice Calc on the server (e.g. `apt install libreoffice-calc`);
 * set SOFFICE_PATH if `soffice` is not on the PATH.
 */
import { execFile } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import * as ExcelJS from 'exceljs';

const run = promisify(execFile);

/** Fit every sheet to one page wide so wide templates are not cut across pages. */
async function fitToPageWidth(xlsx: Buffer): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsx as any);
    workbook.eachSheet(sheet => {
        sheet.pageSetup.fitToPage = true;
        sheet.pageSetup.fitToWidth = 1;
        sheet.pageSetup.fitToHeight = 0;
    });
    return Buffer.from(await workbook.xlsx.writeBuffer());
}

export async function xlsxToPdf(xlsx: Buffer): Promise<Buffer> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onduty-pdf-'));
    try {
        const input = path.join(dir, 'report.xlsx');
        await fs.writeFile(input, await fitToPageWidth(xlsx));
        try {
            await run(process.env.SOFFICE_PATH || 'soffice', [
                // Own profile per run: the service user may have no home directory.
                `-env:UserInstallation=${pathToFileURL(path.join(dir, 'profile'))}`,
                '--headless', '--convert-to', 'pdf', '--outdir', dir, input,
            ], { timeout: 90_000, env: { ...process.env, HOME: dir } });
            return await fs.readFile(path.join(dir, 'report.pdf'));
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
                throw new Error('PDF needs LibreOffice on the server (not found). Send as Excel, or ask your administrator to install it.');
            }
            console.error('PDF conversion failed:', e);
            throw new Error('PDF conversion failed. Send as Excel instead.');
        }
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}
