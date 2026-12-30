/**
 * mailer.ts — server-only SMTP sender for system-generated email (scheduled reports).
 * Reads the full SMTP configuration (including the password) from the DB itself, so
 * it needs no client-supplied settings and is NOT exposed as a server action.
 */
import nodemailer from 'nodemailer';
import { getDb } from '@/lib/db';

export type MailAttachment = { filename: string; content: Buffer };

export async function sendSystemEmail(msg: { to: string[]; subject: string; html: string; attachments?: MailAttachment[] }) {
    const smtp = getDb()!.prepare('SELECT * FROM smtp_settings WHERE id = 1').get() as any;
    if (!smtp?.host || !smtp?.port || !smtp?.user || !smtp?.pass) {
        throw new Error('SMTP is not fully configured (host, port, user and password are required).');
    }
    if (!smtp.fromEmail || !smtp.fromName) {
        throw new Error('SMTP "From Email" and "From Name" are not configured.');
    }
    const port = Number(smtp.port);
    const insecureLocal = process.env.SMTP_ALLOW_INSECURE_TLS === '1'; // test sinks only
    const transporter = nodemailer.createTransport({
        host: smtp.host,
        port,
        secure: port === 465 || smtp.secure === 1 || smtp.secure === true,
        auth: { user: smtp.user, pass: smtp.pass },
        tls: { rejectUnauthorized: !insecureLocal, minVersion: 'TLSv1.2' },
        connectionTimeout: 20000,
        greetingTimeout: 20000,
        socketTimeout: 60000,
    });
    try {
        await transporter.sendMail({
            from: `"${String(smtp.fromName).replace(/"/g, '')}" <${smtp.fromEmail}>`,
            to: msg.to,
            subject: msg.subject,
            html: msg.html,
            attachments: msg.attachments,
        });
    } finally {
        transporter.close();
    }
}
