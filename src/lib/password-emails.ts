/**
 * password-emails.ts — server-only helpers for password reset / temporary password email.
 * SMTP settings come from the database, never from the browser.
 */
import crypto from 'crypto';
import { getDb } from '@/lib/db';
import { sendSystemEmail } from '@/lib/mailer';
import { escapeHtml } from '@/lib/report-schedule-utils';

/**
 * Public address of the app, for links in email sent on behalf of anonymous visitors.
 * Must come from server configuration: a browser-supplied address would let anyone
 * have a victim's reset token mailed with a link to their own site.
 */
export function configuredBaseUrl(): string | null {
    const raw = process.env.APP_URL || process.env.NEXTAUTH_URL || '';
    try {
        const u = new URL(raw);
        return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
    } catch { return null; }
}

type Recipient = { id: string; firstName: string; email: string };

/** Creates a single-use token (replacing earlier ones) and emails the link. */
export async function emailResetLink(user: Recipient, baseUrl: string, validHours: number) {
    const db = getDb()!;
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('DELETE FROM password_reset_tokens WHERE employeeId = ?').run(user.id);
    db.prepare('INSERT INTO password_reset_tokens (token, employeeId, expiresAt) VALUES (?, ?, ?)')
      .run(token, user.id, new Date(Date.now() + validHours * 3600_000).toISOString());
    const link = `${baseUrl.replace(/\/+$/, '')}/reset-password?token=${token}`;
    await sendSystemEmail({
        to: [user.email],
        subject: 'Password Reset Request for OnDuty',
        html: `<p>Hello ${escapeHtml(user.firstName)},</p>
<p>Click the link below to set a new password:</p>
<p><a href="${escapeHtml(link)}">Reset Password</a></p>
<p>This link works once and expires in ${validHours} hour${validHours === 1 ? '' : 's'}. If you did not expect it, you can ignore this email.</p>`,
    });
}

export async function emailTemporaryPassword(user: Recipient, password: string, baseUrl: string | null) {
    await sendSystemEmail({
        to: [user.email],
        subject: 'Your OnDuty temporary password',
        html: `<p>Hello ${escapeHtml(user.firstName)},</p>
<p>An administrator reset your OnDuty password.</p>
<p><strong>Temporary password:</strong> <code>${escapeHtml(password)}</code></p>
${baseUrl ? `<p><a href="${escapeHtml(baseUrl)}">Sign in to OnDuty</a></p>` : ''}
<p>You will be asked to choose a new password when you sign in.</p>`,
    });
}
