import type { UciSection, UciValues } from '../services/UbusClient';

/** As fw4 spells them. */
export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface Bedtime {
  start: string;
  stop: string;
  days: string[];
}

export const DEFAULT_BEDTIME: Bedtime = { start: '21:00', stop: '07:00', days: DAYS };

/**
 * A few devices that belong together, such as a child's. There is no separate
 * record of a person: the firewall rule that pauses them holds the name and the
 * devices, switched off while they are not paused.
 */
export interface Person {
  id: string;
  name: string;
  macs: string[];
  paused: boolean;
  bedtime: Bedtime | null;
}

export const PERSON_NAME_PREFIX = 'Person ';

const isOn = (rule?: UciSection) => !!rule && rule.enabled !== '0';

/** Reads the bedtime of a device (MAC without colons) or person (`person_<id>`). */
export const readBedtime = (rules: UciValues | null, key: string): Bedtime | null => {
  const rule = rules?.[`bedtime_${key}`];
  if (!rule || !isOn(rule)) return null;
  // A bedtime past midnight on some days only is stored as two rules.
  const late = rules?.[`late_bedtime_${key}`];
  const days = String(rule.weekdays ?? '').toLowerCase();
  return {
    start: String(rule.start_time ?? '').slice(0, 5),
    stop: String((late && isOn(late) ? late : rule).stop_time ?? '').slice(0, 5),
    days: days ? DAYS.filter((day) => days.includes(day.toLowerCase())) : DAYS,
  };
};

export const readPeople = (rules: UciValues | null): Person[] =>
  Object.entries(rules ?? {}).flatMap(([section, rule]) => {
    const id = /^block_person_(\w+)$/.exec(section)?.[1];
    if (!id) return [];
    return [{
      id,
      name: String(rule.name ?? '').replace(PERSON_NAME_PREFIX, ''),
      macs: [rule.src_mac ?? []].flat().map((mac) => String(mac).toLowerCase()),
      paused: isOn(rule),
      bedtime: readBedtime(rules, `person_${id}`),
    }];
  });

/** "Mon Tue" or nothing when it is every day. */
export const describeBedtime = ({ start, stop, days }: Bedtime) =>
  `${start}-${stop}${days.length < DAYS.length ? ` ${days.join(' ')}` : ''}`;
