import React, { useState } from 'react';
import { DAYS, DEFAULT_BEDTIME, type Bedtime } from '../utils/people';

interface FieldsProps {
  value: Bedtime;
  onChange: (value: Bedtime) => void;
}

export const BedtimeFields: React.FC<FieldsProps> = ({ value, onChange }) => (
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
    <div className="schedule-form">
      <label className="input-group">
        <span>Starts</span>
        <input type="time" value={value.start} onChange={(e) => onChange({ ...value, start: e.target.value })} />
      </label>
      <label className="input-group">
        <span>Ends</span>
        <input type="time" value={value.stop} onChange={(e) => onChange({ ...value, stop: e.target.value })} />
      </label>
    </div>
  </>
);

interface FormProps {
  bedtime: Bedtime | null;
  disabled: boolean;
  onSave: (bedtime: Bedtime | null) => void;
}

export const BedtimeForm: React.FC<FormProps> = ({ bedtime, disabled, onSave }) => {
  const [draft, setDraft] = useState(bedtime ?? DEFAULT_BEDTIME);

  return (
    <>
      <p>Block internet from the evening of these days:</p>
      <BedtimeFields value={draft} onChange={setDraft} />
      <div className="form-actions">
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
