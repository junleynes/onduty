/**
 * employee-permissions.ts — who may change what on an employee record (server only).
 * The role is read from the database, not the session token, so a demotion applies at once.
 */
import { getDb } from '@/lib/db';
import { requireAuth } from '@/lib/auth-guard';

export type Actor = { id: string; role: string; group: string | null };

export async function getActor(): Promise<Actor> {
    const session = await requireAuth();
    const row = getDb()!.prepare('SELECT id, role, "group" FROM employees WHERE id = ?').get(session.id) as Actor | undefined;
    if (!row) throw new Error('Unauthorized: account no longer exists.');
    return row;
}

/** Fields a member may change on their own record. */
const MEMBER_SELF_FIELDS = new Set(['id', 'firstName', 'lastName', 'middleInitial', 'email', 'phone', 'birthDate', 'gender', 'avatar', 'signature', 'password']);

type Target = { id: string; role: string; group: string | null; email: string };

/**
 * Checks a requested update. Returns an error, or the list of fields that must be ignored.
 */
export function checkEmployeeUpdate(actor: Actor, target: Target, changes: Record<string, any>): { error?: string; ignore: string[] } {
    if (actor.role === 'admin') return { ignore: [] };
    const isSelf = actor.id === target.id;
    const roleChange = changes.role !== undefined && changes.role !== target.role;

    if (!isSelf) {
        if (actor.role !== 'manager') return { error: 'You can only edit your own profile.', ignore: [] };
        if (target.role === 'admin' || !actor.group || target.group !== actor.group) {
            return { error: 'Managers can only edit members of their own group.', ignore: [] };
        }
        if (changes.password) return { error: 'Only an administrator can reset another user\'s password.', ignore: [] };
        if (changes.email !== undefined && String(changes.email).toLowerCase() !== String(target.email).toLowerCase()) {
            return { error: 'Only an administrator can change another user\'s email address.', ignore: [] };
        }
    }
    if (roleChange) return { error: 'Only an administrator can change roles.', ignore: [] };

    const ignore = isSelf && actor.role !== 'manager'
        ? Object.keys(changes).filter(k => !MEMBER_SELF_FIELDS.has(k))
        : [];
    return { ignore };
}
