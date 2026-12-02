import Database from "better-sqlite3";
import { dateKeyTz } from "../common/date";

const INTERRUPTED_TASK_ERROR = "服务重启，任务已中断，请重新提交";
const TERMINAL_TASK_RETENTION_MS = parseInt(
  process.env.SUMMARY_TASK_RETENTION_MS || String(14 * 24 * 60 * 60 * 1000),
  10
);

function cleanupExpiredSessions(db: Database.Database): void {
  try {
    db.prepare("DELETE FROM sessions WHERE datetime(expires_at) <= datetime('now')").run();
  } catch (err) {
    console.error("[maintenance] session cleanup failed", err);
  }
}

function cleanupTerminalTasks(db: Database.Database): void {
  const cutoff = Date.now() - TERMINAL_TASK_RETENTION_MS;
  try {
    db.prepare("DELETE FROM summary_tasks WHERE status IN ('done', 'error') AND updated_at < ?").run(cutoff);
  } catch (err) {
    console.error("[maintenance] old task cleanup failed", err);
  }
}

export function runStartupMaintenance(db: Database.Database): void {
  const now = Date.now();
  const cutoff = now - TERMINAL_TASK_RETENTION_MS;

  cleanupExpiredSessions(db);

  try {
    // Refund the daily quota for interrupted tasks that had consumed a run —
    // they produced nothing, so the user should get the slot back. Refund
    // against the day the task was created (when it was charged).
    const interrupted = db.prepare(
      "SELECT user_id, created_at FROM summary_tasks WHERE status IN ('pending', 'running') AND charged = 1"
    ).all() as Array<{ user_id: number; created_at: number }>;
    if (interrupted.length) {
      const refund = db.prepare(
        "UPDATE daily_usage SET summarize_count = MAX(0, summarize_count - 1) WHERE user_id = ? AND date = ?"
      );
      db.transaction((rows: Array<{ user_id: number; created_at: number }>) => {
        for (const r of rows) refund.run(r.user_id, dateKeyTz(r.created_at));
      })(interrupted);
    }
    db.prepare(
      "UPDATE summary_tasks SET status = 'error', progress = '', error = ?, updated_at = ? WHERE status IN ('pending', 'running')"
    ).run(INTERRUPTED_TASK_ERROR, now);
  } catch (err) {
    console.error("[maintenance] task interruption cleanup failed", err);
  }

  try {
    db.prepare("DELETE FROM summary_tasks WHERE status IN ('done', 'error') AND updated_at < ?").run(cutoff);
  } catch (err) {
    console.error("[maintenance] old task cleanup failed", err);
  }
}

/**
 * Periodic version for long-running processes: expired sessions and old task
 * rows would otherwise only be pruned on the next restart.
 */
export function scheduleMaintenance(db: Database.Database, intervalMs = 6 * 60 * 60 * 1000): NodeJS.Timeout {
  const timer = setInterval(() => {
    cleanupExpiredSessions(db);
    cleanupTerminalTasks(db);
  }, intervalMs);
  timer.unref?.();
  return timer;
}
