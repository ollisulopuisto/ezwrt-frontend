import { useState, type FC } from 'react';
import { DAYS, DEFAULT_BEDTIME, type Bedtime } from '../utils/people';

export const BedtimeFields: FC<{ value: Bedtime; onChange: (value: Bedtime) => void }> = ({ value, onChange }) => (
  <>
    <div className="day-chips">
      {DAYS.map((day) => {
        const on = value.days.includes(day);
        return (
          <button
            key={day}
            type="button"
            className={`day-chip ${on ? 'on' : ''}`}
            aria-pressed={on}
            onClick={() => onChange({
              ...value,
              days: DAYS.filter((d) => (d === day ? !on : value.days.includes(d))),
            })}
          >
            {day}
          </button>
        );
      })}
    </div>
    <label className="inline-field">
      Starts
      <input type="time" value={value.start} onChange={(e) => onChange({ ...value, start: e.target.value })} />
    </label>
    <label className="inline-field">
      Ends
      <input type="time" value={value.stop} onChange={(e) => onChange({ ...value, stop: e.target.value })} />
    </label>
  </>
);

interface FormProps {
  bedtime: Bedtime | null;
  disabled: boolean;
  onSave: (bedtime: Bedtime | null) => void;
}

export const BedtimeForm: FC<FormProps> = ({ bedtime, disabled, onSave }) => {
  const [draft, setDraft] = useState(bedtime ?? DEFAULT_BEDTIME);

  return (
    <>
      <p className="hint">Block internet from the evening of these days:</p>
      <BedtimeFields value={draft} onChange={setDraft} />
      <div className="actions">
        <button className="btn-small btn-primary" disabled={disabled || !draft.days.length} onClick={() => onSave(draft)}>
          {bedtime ? 'Save Bedtime' : 'Enable Bedtime'}
        </button>
        {bedtime && (
          <button className="btn-small btn-danger" disabled={disabled} onClick={() => onSave(null)}>
            Disable Bedtime
          </button>
        )}
      </div>
    </>
  );
};
