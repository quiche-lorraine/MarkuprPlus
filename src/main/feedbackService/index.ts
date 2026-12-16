/**
 * Process-wide access to the feedback service sync, and its periodic run.
 */

import { FeedbackSync } from './FeedbackSync';
import type { FeedbackSyncDeps } from './FeedbackSync';

export { FeedbackSync } from './FeedbackSync';
export { FEEDBACK_SERVICE_SECRET } from './FeedbackServiceClient';
export { normalizeServiceUrl } from '../../shared/feedbackService';

/** How often statuses are read back from the service while the app runs. */
export const FEEDBACK_SYNC_INTERVAL_MS = 5 * 60 * 1000;

let instance: FeedbackSync | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

export function initFeedbackSync(deps: FeedbackSyncDeps): FeedbackSync {
  instance = new FeedbackSync(deps);
  return instance;
}

export function getFeedbackSync(): FeedbackSync | null {
  return instance;
}

/** Syncs now when the service is configured; never throws. */
export async function syncFeedbackServiceQuietly(): Promise<void> {
  const sync = instance;
  if (!sync || !(await sync.isConfigured().catch(() => false))) {
    return;
  }
  const result = await sync.sync();
  if (!result.ok) {
    console.warn('[FeedbackSync] Sync failed:', result.error);
  }
}

export function startFeedbackSyncTimer(): void {
  stopFeedbackSyncTimer();
  timer = setInterval(() => {
    void syncFeedbackServiceQuietly();
  }, FEEDBACK_SYNC_INTERVAL_MS);
  timer.unref?.();
}

export function stopFeedbackSyncTimer(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
