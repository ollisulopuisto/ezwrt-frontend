/**
 * A change is applied with a rollback timer: if the user cannot confirm it,
 * because the change itself cut their connection, the router restores the
 * previous configuration on its own.
 */
export interface PendingApply {
  summary: string;
  expiresAt: number;
  timeout: number;
}

const KEY = 'ezwrtPendingApplyV1';

export const savePendingApply = (pending: PendingApply | null) => {
  if (pending) localStorage.setItem(KEY, JSON.stringify(pending));
  else localStorage.removeItem(KEY);
};

// Survives a reload, so a user who gets disconnected by their own change can
// reconnect and still confirm it before the router reverts.
export const loadPendingApply = (): PendingApply | null => {
  try {
    const pending = JSON.parse(localStorage.getItem(KEY) ?? 'null') as PendingApply | null;
    if (pending && pending.expiresAt > Date.now()) return pending;
  } catch { /* Unreadable is as good as absent. */ }
  savePendingApply(null);
  return null;
};
