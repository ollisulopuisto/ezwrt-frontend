import type { FC, ReactNode } from 'react';
import { describeBedtime, type Bedtime } from '../utils/people';

interface Props {
  name: string;
  details: ReactNode;
  bedtime: Bedtime | null;
  /** What the button undoes. */
  paused: boolean;
  /** Paused at all, also by something the button does not control. */
  blocked?: boolean;
  disabled: boolean;
  onPause: (pause: boolean) => void;
  open: boolean;
  onToggle: () => void;
  /** Shown below while open. */
  children: ReactNode;
}

/** A device or a person: pause on the card, the rest behind a tap. */
export const PauseCard: FC<Props> = ({
  name, details, bedtime, paused, blocked = paused, disabled, onPause, open, onToggle, children,
}) => (
  <div className="pause-card">
    <div className={`card ${blocked ? 'paused' : ''}`}>
      <button className="card-info" aria-expanded={open} onClick={onToggle}>
        <strong>{name}</strong>
        <small>
          {details}
          {bedtime && <span className="bedtime-indicator"> 🌙 {describeBedtime(bedtime)}</span>}
        </small>
      </button>
      <button
        className={`btn-pause ${paused ? 'btn-success' : 'btn-danger'}`}
        aria-label={`${paused ? 'Resume' : 'Pause'} internet for ${name}`}
        disabled={disabled}
        onClick={() => onPause(!paused)}
      >
        {paused ? '▶' : '⏸'}
      </button>
    </div>
    {open && <div className="panel">{children}</div>}
  </div>
);
