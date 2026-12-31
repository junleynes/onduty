/** Date ranges offered when emailing from the Schedule screen (shared by dialog and server). */
import { endOfMonth, endOfWeek, startOfMonth, startOfWeek } from 'date-fns';

export type EmailPeriod = 'week' | 'first-half' | 'second-half';

export function resolveEmailPeriod(period: EmailPeriod, anchor: Date): { from: Date; to: Date } | null {
    const year = anchor.getFullYear(), month = anchor.getMonth();
    switch (period) {
        case 'week': return { from: startOfWeek(anchor, { weekStartsOn: 1 }), to: endOfWeek(anchor, { weekStartsOn: 1 }) };
        case 'first-half': return { from: startOfMonth(anchor), to: new Date(year, month, 15) };
        case 'second-half': return { from: new Date(year, month, 16), to: endOfMonth(anchor) };
        default: return null;
    }
}
