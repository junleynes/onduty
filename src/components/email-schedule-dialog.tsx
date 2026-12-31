'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { Loader2, Mail } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Textarea } from './ui/textarea';
import { Checkbox } from './ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { useToast } from '@/hooks/use-toast';
import { emailSchedule, type ScheduleEmailInput } from '@/app/schedule-email-actions';
import { resolveEmailPeriod, type EmailPeriod } from '@/lib/schedule-email-period';
import type { Employee, Shift } from '@/types';

type Props = {
    isOpen: boolean;
    setIsOpen: (open: boolean) => void;
    currentUser: Employee;
    employees: Employee[];
    shifts: Shift[];
    /** Date currently shown on the Schedule screen. */
    viewedDate: Date;
};

export function EmailScheduleDialog({ isOpen, setIsOpen, currentUser, employees, shifts, viewedDate }: Props) {
    const { toast } = useToast();
    const isAdmin = currentUser.role === 'admin';
    const groups = useMemo(() => [...new Set(employees.map(e => e.group).filter((g): g is string => !!g))].sort(), [employees]);

    const [reportType, setReportType] = useState<ScheduleEmailInput['reportType']>('workSchedule');
    const [fileFormat, setFileFormat] = useState<ScheduleEmailInput['format']>('pdf');
    const [period, setPeriod] = useState<EmailPeriod>('week');
    const [group, setGroup] = useState('');
    const [recipients, setRecipients] = useState('');
    const [message, setMessage] = useState('');
    const [includeDrafts, setIncludeDrafts] = useState(false);
    const [sending, setSending] = useState(false);

    useEffect(() => {
        if (!isOpen) return;
        setRecipients(r => r || currentUser.email || '');
        setGroup(g => g || (isAdmin ? groups[0] ?? '' : currentUser.group ?? ''));
        setIncludeDrafts(false);
    }, [isOpen, currentUser, isAdmin, groups]);

    const range = resolveEmailPeriod(period, viewedDate)!;
    const label = (p: EmailPeriod) => {
        const r = resolveEmailPeriod(p, viewedDate)!;
        return `${format(r.from, 'MMM d')} – ${format(r.to, 'MMM d, yyyy')}`;
    };
    const activeGroup = isAdmin ? group : currentUser.group;
    const memberIds = new Set(employees.filter(e => e.group === activeGroup).map(e => e.id));
    const drafts = shifts.filter(s => s.status === 'draft' && s.employeeId && memberIds.has(s.employeeId)
        && new Date(s.date) >= range.from && new Date(s.date) <= range.to).length;

    const handleSend = async () => {
        setSending(true);
        try {
            const result = await emailSchedule({
                reportType, format: fileFormat, period, group,
                anchor: format(viewedDate, 'yyyy-MM-dd'),
                recipients: recipients.split(/[,;\s]+/).filter(Boolean),
                message, includeDrafts,
            });
            if (result.success) {
                toast({ title: 'Email Sent', description: `${result.files} file${result.files === 1 ? '' : 's'} sent.` });
                setIsOpen(false);
            } else {
                toast({ variant: 'destructive', title: 'Not Sent', description: result.error });
            }
        } finally {
            setSending(false);
        }
    };

    return (
        <Dialog open={isOpen} onOpenChange={o => !sending && setIsOpen(o)}>
            <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Email Schedule</DialogTitle>
                    <DialogDescription>Excel uses your report template; PDF is a plain table. Week and month follow the date shown on the schedule.</DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                    {isAdmin && (
                        <div className="space-y-1">
                            <Label>Group</Label>
                            <Select value={group} onValueChange={setGroup}>
                                <SelectTrigger><SelectValue placeholder="Select a group" /></SelectTrigger>
                                <SelectContent>{groups.map(g => <SelectItem key={g} value={g}>{g}</SelectItem>)}</SelectContent>
                            </Select>
                        </div>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                            <Label>Report</Label>
                            <Select value={reportType} onValueChange={v => setReportType(v as ScheduleEmailInput['reportType'])}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="workSchedule">Work Schedule</SelectItem>
                                    <SelectItem value="attendance">Attendance Sheet</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="space-y-1">
                            <Label>File type</Label>
                            <Select value={fileFormat} onValueChange={v => setFileFormat(v as ScheduleEmailInput['format'])}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="pdf">PDF</SelectItem>
                                    <SelectItem value="xlsx">Excel</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                    </div>
                    <div className="space-y-1">
                        <Label>Period</Label>
                        <Select value={period} onValueChange={v => setPeriod(v as EmailPeriod)}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="week">Week: {label('week')}</SelectItem>
                                <SelectItem value="first-half">1–15: {label('first-half')}</SelectItem>
                                <SelectItem value="second-half">16–end: {label('second-half')}</SelectItem>
                            </SelectContent>
                        </Select>
                        {reportType === 'attendance' && fileFormat === 'xlsx' && <p className="text-xs text-muted-foreground">One full Monday–Sunday sheet for each week the period touches.</p>}
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="schedule-email-to">To</Label>
                        <Input id="schedule-email-to" value={recipients} onChange={e => setRecipients(e.target.value)} placeholder="name@example.com, other@example.com" />
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="schedule-email-message">Message (optional)</Label>
                        <Textarea id="schedule-email-message" rows={3} value={message} onChange={e => setMessage(e.target.value)} />
                    </div>
                    {drafts > 0 && (
                        <div className="rounded-md border border-amber-500/50 p-3 space-y-2">
                            <p className="text-sm">{drafts} unpublished draft shift{drafts === 1 ? '' : 's'} in this period. Left out unless you include {drafts === 1 ? 'it' : 'them'}, so those days will look empty.</p>
                            <label className="flex items-center gap-2 text-sm cursor-pointer">
                                <Checkbox checked={includeDrafts} onCheckedChange={v => setIncludeDrafts(!!v)} />
                                Include drafts
                            </label>
                        </div>
                    )}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={() => setIsOpen(false)} disabled={sending}>Cancel</Button>
                    <Button onClick={handleSend} disabled={sending || !recipients.trim() || !activeGroup}>
                        {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" />}
                        {sending ? 'Sending...' : 'Send'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
