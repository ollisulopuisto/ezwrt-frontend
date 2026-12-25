import { useLayoutEffect, useState, type FC } from 'react';
import { useStore } from '../store/useStore';

const formatRemaining = (ms: number) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * Shown while a change is applied but unconfirmed. If the change cut the user's
 * connection they never see this, which is the point: the router rolls back on
 * its own when the timer runs out.
 */
export const ApplyBanner: FC = () => {
  const pendingApply = useStore((s) => s.pendingApply);
  const busy = useStore((s) => s.busy);
  const confirmApply = useStore((s) => s.confirmApply);
  const revertApply = useStore((s) => s.revertApply);
  const applyExpired = useStore((s) => s.applyExpired);
  const [remaining, setRemaining] = useState(0);

  // Before the first paint, or the banner would open with "Time is up".
  useLayoutEffect(() => {
    if (!pendingApply) return;
    const tick = () => {
      const left = pendingApply.expiresAt - Date.now();
      setRemaining(left);
      if (left > 0) return;
      clearInterval(interval);
      applyExpired();
    };
    const interval = setInterval(tick, 250);
    tick();
    return () => clearInterval(interval);
  }, [pendingApply, applyExpired]);

  if (!pendingApply) return null;

  const left = Math.min(100, Math.max(0, remaining / (pendingApply.timeout * 10)));

  return (
    <div className={`apply-banner ${remaining <= 20000 ? 'urgent' : ''}`}>
      <div className="apply-banner-text">
        <strong role="alert">{pendingApply.summary}</strong>
        <span>
          {remaining > 0
            ? <>Still connected? Confirm within <b>{formatRemaining(remaining)}</b> or the router restores the previous settings.</>
            : 'Time is up. Checking that the router restored the previous settings.'}
        </span>
      </div>
      <div className="apply-countdown" aria-hidden="true">
        <div className="apply-countdown-bar" style={{ width: `${left}%` }} />
      </div>
      <div className="apply-banner-actions">
        <button className="btn-success" disabled={busy || remaining <= 0} onClick={confirmApply}>
          Everything works — keep it
        </button>
        <button className="btn-small" disabled={busy} onClick={revertApply}>Undo now</button>
      </div>
    </div>
  );
};
