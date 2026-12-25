import type { FC } from 'react';
import { useLocked, useStore } from '../store/useStore';
import { Module, Pill } from './Module';

/**
 * Software flow offloading is off by default on OpenWrt, and on modest hardware
 * that ceiling is easy to mistake for the ISP's: a router that caps a 250/25
 * line at 200 Mbit/s looks exactly like a 200 Mbit/s plan. This surfaces the
 * setting instead of flipping it during install, so the change is visible,
 * explained, and covered by the same rollback timer as everything else.
 */
export const PerformanceModule: FC = () => {
  const flowOffloading = useStore((s) => s.flowOffloading);
  const sqmActive = useStore((s) => s.sqmActive);
  const setFlowOffloading = useStore((s) => s.setFlowOffloading);
  const locked = useLocked();

  // Nothing readable to act on: no firewall defaults section, or no permission
  // to read it.
  if (flowOffloading === null) return null;

  const blockedBySqm = !flowOffloading && sqmActive === true;
  const sqmUnknown = !flowOffloading && sqmActive === null;

  return (
    <Module title="Fast Forwarding" className="performance" aside={<Pill on={flowOffloading}>{flowOffloading ? 'ON' : 'OFF'}</Pill>}>
      {flowOffloading ? (
        <>
          <p className="hint">
            Your router is passing traffic the quick way, which lets it reach higher
            speeds without working as hard.
          </p>
          <p className="hint">
            One trade-off: because this traffic skips the counting step, per-device
            usage totals will read low while it is on.
          </p>
          <button
            onClick={() => setFlowOffloading(false)}
            disabled={locked}
            className="btn-danger"
          >
            Turn Off Fast Forwarding
          </button>
        </>
      ) : (
        <>
          <p className="hint">
            Your router is forwarding traffic the slow way. Switching this on lets it
            handle more speed with less effort. On a comparable router this measured
            about a quarter more throughput while using less processing power. If your
            connection has always felt capped below what you pay for, this is the
            first thing worth trying.
          </p>

          {blockedBySqm && (
            <p className="hint">
              <strong>Not recommended on this router.</strong> You have SQM traffic
              shaping switched on, which keeps video calls and gaming smooth while
              something else is downloading. Fast forwarding skips that shaping, so
              you would gain speed and lose smoothness. Leaving it off is the better
              trade here.
            </p>
          )}

          {sqmUnknown && (
            <p className="hint">
              One thing to know: if you have set up SQM traffic shaping for
              bufferbloat, this bypasses it. We could not check from here, so if that
              means nothing to you, you almost certainly do not have it.
            </p>
          )}

          <button
            onClick={() => setFlowOffloading(true)}
            disabled={locked || blockedBySqm}
            className="btn-success"
          >
            {blockedBySqm ? 'Not Available (SQM Is On)' : 'Turn On Fast Forwarding'}
          </button>
        </>
      )}
    </Module>
  );
};
