import { useState, type FC, type PointerEvent } from 'react';
import { useLocked, useStore } from '../store/useStore';
import type { TrafficRate } from '../store/routerData';
import { Module } from './Module';

const WIDTH = 300;
const HEIGHT = 100;
/** Below this a line near the bottom says "quiet" better than a full-height one. */
const MIN_TOP = 1;

const formatUptime = (seconds: number) => {
  const minutes = Math.floor(seconds / 60);
  const [d, h, m] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  return d ? `${d}d ${h}h` : `${h}h ${m}m`;
};

const formatRate = (mbits: number) => `${mbits < 10 ? mbits.toFixed(1) : Math.round(mbits)} Mbit/s`;

const formatBytes = (bytes: number) =>
  bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;

const TrafficChart: FC<{ history: TrafficRate[]; at: number; onPoint: (index: number | null) => void }> = ({ history, at, onPoint }) => {
  const top = Math.max(MIN_TOP, ...history.flatMap(({ down, up }) => [down, up]));
  const last = Math.max(history.length - 1, 1);
  const x = (i: number) => (i / last) * WIDTH;
  const points = (key: keyof TrafficRate) =>
    history.map((rate, i) => `${x(i)},${HEIGHT - (rate[key] / top) * HEIGHT}`).join(' ');
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    onPoint(Math.min(last, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * last))));
  };

  return (
    <figure className="chart-container">
      <figcaption>Last minutes, up to {formatRate(top)}</figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="traffic-chart"
        aria-hidden="true"
        onPointerMove={move}
        onPointerLeave={() => onPoint(null)}
      >
        <line className="crosshair" x1={x(at)} x2={x(at)} y1="0" y2={HEIGHT} />
        <polyline points={points('up')} className="line-up" />
        <polyline points={points('down')} className="line-down" />
      </svg>
    </figure>
  );
};

export const StatusModule: FC = () => {
  const uptime = useStore((s) => s.uptime);
  const history = useStore((s) => s.trafficHistory);
  const total = useStore((s) => s.trafficTotal);
  const rebootRouter = useStore((s) => s.rebootRouter);
  const locked = useLocked();
  const [pointed, setPointed] = useState<number | null>(null);

  const at = Math.min(pointed ?? Infinity, history.length - 1);
  const rate = history[at];
  const restart = () => {
    if (window.confirm('Restart the router? Everyone loses their connection for a minute or two.')) rebootRouter();
  };

  return (
    <Module
      title="System Status"
      className="status-dashboard"
      aside={<button className="btn-small" onClick={restart} disabled={locked}>Restart</button>}
    >
      <dl className="stats">
        <div>
          <dt>Uptime</dt>
          <dd>{formatUptime(uptime)}</dd>
        </div>
        {total && (
          <>
            <div className="down">
              <dt>Download</dt>
              <dd>{rate ? formatRate(rate.down) : '…'}</dd>
            </div>
            <div className="up">
              <dt>Upload</dt>
              <dd>{rate ? formatRate(rate.up) : '…'}</dd>
            </div>
          </>
        )}
      </dl>
      {history.length > 1 && <TrafficChart history={history} at={at} onPoint={setPointed} />}
      {total && (
        <p className="hint">Since the last restart: {formatBytes(total.down)} down, {formatBytes(total.up)} up.</p>
      )}
    </Module>
  );
};
