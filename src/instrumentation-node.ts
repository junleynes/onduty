import { startReportScheduler } from '@/lib/report-scheduler';

export function startScheduler() {
    if (process.env.NEXT_PHASE === 'phase-production-build') return;
    if (process.env.DISABLE_REPORT_SCHEDULER === '1') return;
    startReportScheduler();
}
