import { isValidUciSection, isValidWifiSsid } from '../utils/validation';
import type { RouterData } from './routerData';

export interface SettingsBackup {
  savedAt: string;
  // SSIDs only. WiFi keys are deliberately not stored: localStorage is plain
  // text, and crypto.subtle does not exist on an http:// origin (not a secure
  // context), so there is no honest way to encrypt them here.
  wifi: Record<string, { ssid: string }>;
  /** null when adblock was not there to read. */
  adblockEnabled: boolean | null;
  guestWifiEnabled: boolean;
  vpnEnabled: boolean;
}

const KEY = 'ezwrtSettingsBackupV1';

export const saveBackup = ({ wifiConfig, adblockEnabled, guestWifiEnabled, vpnStatus }: RouterData): string => {
  const wifi: SettingsBackup['wifi'] = {};
  for (const [section, { ssid }] of Object.entries(wifiConfig ?? {})) {
    if (ssid) wifi[section] = { ssid };
  }
  const savedAt = new Date().toISOString();
  const backup: SettingsBackup = { savedAt, wifi, adblockEnabled, guestWifiEnabled, vpnEnabled: !!vpnStatus?.up };
  localStorage.setItem(KEY, JSON.stringify(backup));
  return savedAt;
};

/** The snapshot, or a sentence on why there is none to restore. */
export const loadBackup = (): SettingsBackup | string => {
  const raw = localStorage.getItem(KEY);
  if (!raw) return 'No saved settings snapshot found.';
  let backup: SettingsBackup;
  try {
    backup = JSON.parse(raw) as SettingsBackup;
  } catch {
    return 'The saved snapshot is corrupted and cannot be restored. Please save a new one.';
  }
  // Storage can be edited, so nothing in it goes to the router unchecked.
  const valid = Object.entries(backup.wifi ?? {}).every(
    ([section, wifi]) => isValidUciSection(section) && isValidWifiSsid(wifi?.ssid)
  );
  return valid ? backup : 'The saved snapshot holds an invalid WiFi name and cannot be restored.';
};

export const backupTimestamp = (): string | null => {
  const backup = loadBackup();
  return typeof backup === 'object' && typeof backup.savedAt === 'string' ? backup.savedAt : null;
};

// Snapshots written before 26.8.12 stored WiFi keys. Scrub them on load so
// upgrading removes the stored secret instead of only ceasing to add it.
export const scrubLegacyBackup = () => {
  const raw = localStorage.getItem(KEY);
  if (!raw?.includes('"key"')) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(JSON.parse(raw, (name, value) => (name === 'key' ? undefined : value))));
  } catch {
    localStorage.removeItem(KEY);
  }
};
