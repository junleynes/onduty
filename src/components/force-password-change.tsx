'use client';

/** Blocks the app until a user with a temporary password chooses their own. */
import React, { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PASSWORD_RULES, validatePassword } from '@/lib/password-rules';
import { updatePassword } from '@/app/employee-actions';

export function ForcePasswordChange({ userId, onChanged, onLogout }: { userId: string; onChanged: () => void; onLogout: () => void }) {
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const { valid, errors } = validatePassword(password);
        if (!valid) { setError(errors[0]); return; }
        if (password !== confirm) { setError('Passwords do not match.'); return; }
        setSaving(true);
        try {
            const result = await updatePassword(userId, password);
            if (result.success) onChanged();
            else setError(result.error || 'Could not change the password.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog open>
            <DialogContent className="sm:max-w-md [&>button]:hidden" onEscapeKeyDown={e => e.preventDefault()} onInteractOutside={e => e.preventDefault()}>
                <DialogHeader>
                    <DialogTitle>Choose a new password</DialogTitle>
                    <DialogDescription>Your current password is temporary. Set your own to continue.</DialogDescription>
                </DialogHeader>
                <form onSubmit={submit} className="space-y-3">
                    <Input type="password" autoComplete="new-password" placeholder="New password" value={password} onChange={e => { setPassword(e.target.value); setError(''); }} disabled={saving} />
                    <Input type="password" autoComplete="new-password" placeholder="Confirm new password" value={confirm} onChange={e => { setConfirm(e.target.value); setError(''); }} disabled={saving} />
                    <ul className="space-y-0.5">
                        {PASSWORD_RULES.map(rule => (
                            <li key={rule.message} className={`text-xs ${rule.test(password) ? 'text-green-600' : 'text-muted-foreground'}`}>
                                {rule.test(password) ? '✓' : '○'} {rule.message}
                            </li>
                        ))}
                    </ul>
                    {error && <p className="text-sm text-destructive">{error}</p>}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onLogout} disabled={saving}>Sign out</Button>
                        <Button type="submit" disabled={saving || !password || !confirm}>{saving ? 'Saving...' : 'Set password'}</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
