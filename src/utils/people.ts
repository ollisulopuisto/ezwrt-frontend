import type { UciSection, UciValues } from '../services/UbusClient';
import { isValidMacAddress, isValidPersonName, isValidTimeString } from './validation';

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

/** The part of a section name that stands for a device. */
export const macKey = (mac: string) => mac.replace(/[:-]/g, '').toLowerCase();

/** UCI switches a section off with `enabled '0'`; without the option it is on. */
export const isOn = (rule?: UciSection) => !!rule && rule.enabled !== '0';

/** Reads the bedtime of a device (its `macKey`) or person (`person_<id>`). */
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

/** A sentence for the user, or null when it is fine. */
export const bedtimeProblem = (bedtime: Bedtime | null): string | null => {
  if (!bedtime) return null;
  const { start, stop, days } = bedtime;
  if (!isValidTimeString(start) || !isValidTimeString(stop) || start === stop) {
    return 'A bedtime needs two different times.';
  }
  return DAYS.some((day) => days.includes(day)) ? null : 'Pick at least one day for the bedtime.';
};

export const personProblem = ({ name, macs, bedtime }: Person): string | null => {
  if (!isValidPersonName(name)) {
    return 'Give the person a name of up to 32 letters, numbers, spaces, dots or dashes.';
  }
  // A rule without a MAC address would block everyone.
  if (!macs.length || !macs.every(isValidMacAddress)) return 'Pick at least one device for this person.';
  return bedtimeProblem(bedtime);
};
