import { useEffect, type FC } from 'react';
import { useStore } from '../store/useStore';

const INFO_MS = 6000;

/** The outcome of the last action. Errors stay until they are dismissed. */
export const NoticeBar: FC = () => {
  const notice = useStore((s) => s.notice);
  const clearNotice = useStore((s) => s.clearNotice);

  useEffect(() => {
    if (notice?.tone !== 'info') return;
    const timer = setTimeout(clearNotice, INFO_MS);
    return () => clearTimeout(timer);
  }, [notice, clearNotice]);

  return (
    <div className="notice-area" role="status">
      {notice && (
        <div className={`notice ${notice.tone}`}>
          <span>{notice.text}</span>
          <button className="btn-icon" aria-label="Dismiss" onClick={clearNotice}>✕</button>
        </div>
      )}
    </div>
  );
};
