/**
 * Runs once when the Next.js server starts. Starts the scheduled-report runner
 * (Node runtime only — never in the Edge runtime or during `next build`).
 *
 * The Node-only import MUST stay inside the `NEXT_RUNTIME === 'nodejs'` block so the
 * Edge bundle drops it (otherwise better-sqlite3/fs get pulled into Edge and the build fails).
 */
export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { startScheduler } = await import('./instrumentation-node');
        startScheduler();
    }
}
