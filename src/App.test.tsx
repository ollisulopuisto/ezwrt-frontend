// @vitest-environment happy-dom
import { act, Profiler, type ComponentType, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { AdblockModule } from './components/AdblockModule';
import { ApplyBanner } from './components/ApplyBanner';
import { DeviceModule } from './components/DeviceModule';
import { FirewallModule } from './components/FirewallModule';
import { GuestWifiModule } from './components/GuestWifiModule';
import { NoticeBar } from './components/NoticeBar';
import { PeopleModule } from './components/PeopleModule';
import { PerformanceModule } from './components/PerformanceModule';
import { SetupModule } from './components/SetupModule';
import { StatusModule } from './components/StatusModule';
import { VpnModule } from './components/VpnModule';
import { WiFiModule } from './components/WiFiModule';
import { useStore } from './store/useStore';
import { DEFAULT_BEDTIME } from './utils/people';

/** What the user sees and presses, on the real store with its actions stubbed. */

const initialState = useStore.getState();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;

const mount = (element: ReactElement) => act(async () => { root.render(element); });
const setState = (state: Partial<typeof initialState>) => act(async () => { useStore.setState(state); });
const text = () => container.textContent!;
const button = (label: string | RegExp) => {
  const found = [...container.querySelectorAll('button')].find((b) =>
    typeof label === 'string' ? b.textContent!.trim() === label : label.test(b.textContent!));
  if (!found) throw new Error(`No button ${label} in: ${text()}`);
  return found;
};
const click = (target: Element) => act(async () => { (target as HTMLElement).click(); });
/** The field with that label, as a screen reader finds it. */
const field = (label: string) => {
  const found = [...container.querySelectorAll('label')].find((l) => l.textContent!.trim().startsWith(label));
  if (!found) throw new Error(`No field ${label} in: ${text()}`);
  return found.querySelector<HTMLInputElement>('input, select')!;
};
const type = (label: string, value: string) => act(async () => {
  const input = field(label);
  // React tracks the value it last set, so go through the native setter.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
});
const saved = () => vi.fn(async () => true);
const answer = (yes: boolean) => { window.confirm = () => yes; };

const PENDING = { summary: 'Test change', expiresAt: Date.now() + 90000, timeout: 90 };
const PHONE = { hostname: 'Phone', ip: '192.168.1.2', mac: '00:11:22:33:44:55' };
const WIFI = {
  radio0: { band: '2g' },
  radio1: { band: '5g' },
  home: { ssid: 'Home', key: 'password123', disabled: '0', device: 'radio1' },
  guest: { ssid: 'EZ-Guest', key: 'guestpass123', disabled: '1', device: 'radio0' },
};
const FORWARDS = {
  cfg1: { '.type': 'defaults' },
  drop: { '.type': 'redirect', name: 'SNAT', target: 'SNAT' },
  nas: { '.type': 'redirect', name: 'NAS', proto: 'tcp', src_dport: '8080', dest_ip: '192.168.1.5', dest_port: '80', target: 'DNAT' },
};
/** Everything on screen. */
const FULL: Partial<typeof initialState> = {
  wifiConfig: WIFI, guestWifiSection: 'guest', firewallRules: FORWARDS, devices: [PHONE],
  adblockEnabled: true, flowOffloading: false, sqmActive: false, vpnStatus: { up: false, ip: 'Not Connected', uptime: 0 },
  trafficTotal: { down: 1, up: 1 },
};

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  useStore.setState(initialState, true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('App polling', () => {
  const setVisible = (state: string) => act(async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state as DocumentVisibilityState);
    document.dispatchEvent(new Event('visibilitychange'));
  });

  it('asks the router nothing until there is a password', async () => {
    vi.useFakeTimers();
    const fetchData = vi.fn();
    useStore.setState({ fetchData, routerPass: '' });
    await mount(<App />);
    await act(async () => { vi.advanceTimersByTime(60000); });
    expect(fetchData).not.toHaveBeenCalled();
  });

  it('polls every 15 seconds, pauses while hidden and refreshes on return', async () => {
    vi.useFakeTimers();
    const fetchData = vi.fn();
    useStore.setState({ fetchData, routerPass: 'secret' });
    await mount(<App />);
    expect(fetchData).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(15000); });
    expect(fetchData).toHaveBeenCalledTimes(2);

    await setVisible('hidden');
    await act(async () => { vi.advanceTimersByTime(60000); });
    expect(fetchData).toHaveBeenCalledTimes(2);

    await setVisible('visible');
    expect(fetchData).toHaveBeenCalledTimes(3);
  });

  it('shows only the sign-in form until the router has answered', async () => {
    await mount(<App />);
    expect([...container.querySelectorAll('h2')].map((h) => h.textContent)).toEqual(['Router Connection']);
    await setState(FULL);
    expect([...container.querySelectorAll('h2')].map((h) => h.textContent)).toEqual([
      'Router Connection', 'System Status', 'Privacy (VPN)', 'Fast Forwarding', 'Port Forwarding',
      'People', 'Connected Devices', 'WiFi Settings', 'Guest WiFi', 'Adblock',
    ]);
  });

  it('keeps the dashboard on screen when a later poll fails', async () => {
    await mount(<App />);
    await setState({ ...FULL, error: 'Router is away' });
    expect(text()).toContain('Router is away');
    expect(text()).toContain('Adblock');
  });
});

describe('controls', () => {
  it('lock while a change is on its way or unconfirmed', async () => {
    useStore.setState(FULL);
    await mount(<App />);
    const locked = () => [...container.querySelectorAll('button')]
      .filter((b) => b.disabled).map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(locked()).toEqual([]);
    const all = [
      'Sign out', 'Restart', 'Connect VPN', 'Turn On Fast Forwarding', 'Turn Off', 'Remove',
      'Pause internet for Phone', 'Turn On Guest WiFi', 'Disable Adblock',
    ];
    await setState({ busy: true });
    expect(locked()).toEqual(all);
    await setState({ busy: false, pendingApply: PENDING });
    expect(locked()).toEqual(all);
  });

  it('sign in with what the user typed, and out again', async () => {
    const [connect, signOut] = [vi.fn(), vi.fn()];
    useStore.setState({ connect, signOut });
    await mount(<SetupModule />);
    expect(field('Router password').type).toBe('password');
    await type('Router address', 'openwrt.lan');
    await type('Username', 'olga');
    await type('Router password', 'hunter2');
    await click(field('Remember the password'));
    await click(button('Update & Connect'));
    expect(connect).toHaveBeenCalledWith({
      routerIp: 'openwrt.lan', routerUser: 'olga', routerPass: 'hunter2', rememberPassword: true,
    });

    await setState({ wifiConfig: WIFI, routerIp: 'openwrt.lan' });
    expect(text()).toContain('Signed in to openwrt.lan');
    expect(container.querySelector('form')).toBeNull();
    await click(button('Sign out'));
    expect(signOut).toHaveBeenCalledTimes(1);
    await click(button('Change'));
    expect(field('Router address').value).toBe('openwrt.lan');
  });

  it('save a snapshot, and restore it only after a question', async () => {
    const [saveSettingsBackup, restoreSettingsBackup] = [vi.fn(), saved()];
    useStore.setState({ wifiConfig: WIFI, saveSettingsBackup, restoreSettingsBackup, settingsBackupAt: null });
    await mount(<SetupModule />);
    expect(text()).not.toContain('Restore');
    await click(button('Save Settings Snapshot'));
    expect(saveSettingsBackup).toHaveBeenCalledTimes(1);

    await setState({ settingsBackupAt: '2026-11-09T12:00:00.000Z' });
    expect(text()).toContain('Snapshot saved:');
    answer(false);
    await click(button('Restore Saved Snapshot'));
    expect(restoreSettingsBackup).not.toHaveBeenCalled();
    answer(true);
    await click(button('Restore Saved Snapshot'));
    expect(restoreSettingsBackup).toHaveBeenCalledTimes(1);
  });

  it('show speeds and totals, and restart only after a question', async () => {
    const rebootRouter = vi.fn(async () => {});
    useStore.setState({ rebootRouter, uptime: 3900, trafficTotal: { down: 2.5e9, up: 3e6 }, trafficHistory: [] });
    await mount(<StatusModule />);
    expect(text()).toContain('1h 5m');
    expect(text()).toContain('2.5 GB down, 3 MB up');
    expect(container.querySelector('svg')).toBeNull();

    await setState({ trafficHistory: [{ down: 10, up: 0 }, { down: 20, up: 5 }] });
    expect(container.querySelector('.down dd')!.textContent).toBe('20 Mbit/s');
    expect(container.querySelector('.up dd')!.textContent).toBe('5.0 Mbit/s');
    expect(container.querySelector('.line-down')!.getAttribute('points')).toBe('0,50 300,0');
    expect(container.querySelector('.line-up')!.getAttribute('points')).toBe('0,100 300,75');

    answer(false);
    await click(button('Restart'));
    expect(rebootRouter).not.toHaveBeenCalled();
    answer(true);
    await click(button('Restart'));
    expect(rebootRouter).toHaveBeenCalledTimes(1);
  });

  it('save only what was edited on a WiFi network, and stay open if that fails', async () => {
    const updateWifi = vi.fn(async () => false);
    useStore.setState({ updateWifi, wifiConfig: WIFI, guestWifiSection: 'guest' });
    await mount(<WiFiModule />);
    expect([...container.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['5GHz', '2.4GHz (Guest), turned off']);

    await click(button('Edit'));
    expect(button('Save').disabled).toBe(true);
    await type('Network name', 'Home 2');
    await click(button('Save'));
    expect(updateWifi).toHaveBeenCalledWith('home', { ssid: 'Home 2' });
    expect(field('Network name').value).toBe('Home 2');

    updateWifi.mockResolvedValue(true);
    await click(button('Save'));
    expect(container.querySelector('form')).toBeNull();
  });

  it('ask no password for an open network', async () => {
    useStore.setState({ wifiConfig: { cafe: { ssid: 'Open' } } });
    await mount(<WiFiModule />);
    await click(button('Edit'));
    expect(text()).not.toContain('Password');
  });

  it('show a QR code on demand', async () => {
    useStore.setState({ wifiConfig: WIFI });
    await mount(<WiFiModule />);
    expect(container.querySelector('img')).toBeNull();
    await click(button('Show QR Code'));
    await act(() => vi.dynamicImportSettled());
    expect(container.querySelector('img')!.src).toMatch(/^data:image/);
    await click(button('Hide QR Code'));
    expect(container.querySelector('img')).toBeNull();
  });

  it('add, switch off and remove a port forward', async () => {
    const [addPortForward, setPortForwardEnabled, deletePortForward] = [saved(), saved(), saved()];
    useStore.setState({ addPortForward, setPortForwardEnabled, deletePortForward, firewallRules: FORWARDS });
    await mount(<FirewallModule />);
    expect(container.querySelectorAll('.card')).toHaveLength(1);
    expect(text()).toContain('TCP 8080 → 192.168.1.5:80');
    await click(button('Turn Off'));
    expect(setPortForwardEnabled).toHaveBeenCalledWith('nas', false);
    answer(false);
    await click(button('Remove'));
    expect(deletePortForward).not.toHaveBeenCalled();
    answer(true);
    await click(button('Remove'));
    expect(deletePortForward).toHaveBeenCalledWith('nas');

    await click(button('Add'));
    await type('Rule Name', 'Game ');
    await type('Protocol', 'tcp udp');
    await type('External Port', '27015');
    await type('Internal IP', ' 192.168.1.9');
    await type('Internal Port', '27016');
    await click(button('Add Rule'));
    expect(addPortForward).toHaveBeenCalledWith({
      name: 'Game', proto: 'tcp udp', src_dport: '27015', dest_ip: '192.168.1.9', dest_port: '27016',
    });
    expect(container.querySelector('form')).toBeNull();
  });

  it('switch adblock and show which way it is, where it is installed', async () => {
    const toggleAdblock = saved();
    useStore.setState({ toggleAdblock, adblockEnabled: true });
    await mount(<AdblockModule />);
    expect(container.querySelector('.status-pill')!.textContent).toBe('ON');
    await click(button('Disable Adblock'));
    expect(toggleAdblock).toHaveBeenCalledTimes(1);
    await setState({ adblockEnabled: false });
    expect(button('Enable Adblock')).toBeTruthy();
    await setState({ adblockEnabled: null });
    expect(text()).toBe('');
  });

  it('switch the guest network and show how to join it', async () => {
    const toggleGuestWifi = saved();
    useStore.setState({ toggleGuestWifi, wifiConfig: WIFI, guestWifiSection: 'guest', guestWifiEnabled: true });
    await mount(<GuestWifiModule />);
    expect(text()).toMatch(/ON.*EZ-Guest.*guestpass123/);
    await click(button('Turn Off Guest WiFi'));
    expect(toggleGuestWifi).toHaveBeenCalledTimes(1);
    await setState({ guestWifiEnabled: false });
    expect(button('Turn On Guest WiFi')).toBeTruthy();
    await setState({ guestWifiSection: null });
    expect(text()).toBe('');
  });

  it('connect and disconnect the VPN, where there is one', async () => {
    const toggleVpn = saved();
    useStore.setState({ toggleVpn, vpnStatus: { up: true, ip: '10.0.0.2', uptime: 120 } });
    await mount(<VpnModule />);
    expect(text()).toMatch(/PROTECTED.*10\.0\.0\.2.*2 minutes/);
    await click(button('Disconnect VPN'));
    expect(toggleVpn).toHaveBeenCalledTimes(1);
    await setState({ vpnStatus: { up: false, ip: 'Not Connected', uptime: 0 } });
    expect(text()).toContain('UNPROTECTED');
    expect(button('Connect VPN')).toBeTruthy();
    await setState({ vpnStatus: null });
    expect(text()).toBe('');
  });

  it('offer fast forwarding, unless SQM would suffer', async () => {
    const setFlowOffloading = saved();
    useStore.setState({ setFlowOffloading, flowOffloading: false, sqmActive: false });
    await mount(<PerformanceModule />);
    await click(button('Turn On Fast Forwarding'));
    expect(setFlowOffloading).toHaveBeenLastCalledWith(true);
    await setState({ sqmActive: true });
    expect(text()).toContain('Not recommended on this router');
    expect(button('Not Available (SQM Is On)').disabled).toBe(true);
    await setState({ flowOffloading: true });
    await click(button('Turn Off Fast Forwarding'));
    expect(setFlowOffloading).toHaveBeenLastCalledWith(false);
    await setState({ flowOffloading: null });
    expect(text()).toBe('');
  });

  it('pause, resume and schedule the device on that row', async () => {
    const [toggleDeviceInternet, setDeviceBedtime] = [saved(), saved()];
    useStore.setState({
      toggleDeviceInternet, setDeviceBedtime,
      devices: [PHONE, { hostname: '', ip: '192.168.1.3', mac: 'aa:bb:cc:dd:ee:ff' }],
      firewallRules: { block_aabbccddeeff: { target: 'REJECT', enabled: '1' } },
    });
    await mount(<DeviceModule />);
    expect(text()).toContain('Unknown Device');
    expect(container.querySelectorAll('.card.paused')).toHaveLength(1);

    await click(button('⏸'));
    expect(toggleDeviceInternet).toHaveBeenLastCalledWith(PHONE.mac, true);
    await click(button('▶'));
    expect(toggleDeviceInternet).toHaveBeenLastCalledWith('aa:bb:cc:dd:ee:ff', false);

    await click(button(/Phone/));
    await click(button('Enable Bedtime'));
    expect(setDeviceBedtime).toHaveBeenLastCalledWith(PHONE.mac, DEFAULT_BEDTIME);

    await setState({ devices: [] });
    expect(text()).toContain('No devices found.');
  });

  it('show a saved bedtime and let the user change its days or turn it off', async () => {
    const setDeviceBedtime = saved();
    useStore.setState({
      setDeviceBedtime,
      devices: [PHONE],
      firewallRules: {
        bedtime_001122334455: { start_time: '22:30', stop_time: '23:59:59', weekdays: 'Fri Sat', enabled: '1' },
        late_bedtime_001122334455: { start_time: '00:00:00', stop_time: '08:00', weekdays: 'Sat Sun', enabled: '1' },
      },
    });
    await mount(<DeviceModule />);
    expect(text()).toContain('22:30-08:00 Fri Sat');

    await click(button(/Phone/));
    await click(button('Sat'));
    await click(button('Save Bedtime'));
    expect(setDeviceBedtime).toHaveBeenLastCalledWith(PHONE.mac, { start: '22:30', stop: '08:00', days: ['Fri'] });
    await click(button('Disable Bedtime'));
    expect(setDeviceBedtime).toHaveBeenLastCalledWith(PHONE.mac, null);
  });

  it('add, pause and remove a person', async () => {
    const [savePerson, deletePerson] = [saved(), saved()];
    useStore.setState({
      savePerson, deletePerson, firewallRules: {},
      devices: [{ ...PHONE, hostname: 'Tablet' }, { hostname: 'TV', ip: '192.168.1.3', mac: 'aa:bb:cc:dd:ee:ff' }],
    });
    await mount(<><PeopleModule /><DeviceModule /></>);
    await click(button('Add a person'));
    expect(button('Save').disabled).toBe(true);
    await type('Name', 'Emma');
    await click(field('Tablet'));
    await click(button('Save'));
    const emma = { name: 'Emma', macs: [PHONE.mac], paused: false, bedtime: null };
    expect(savePerson).toHaveBeenLastCalledWith({ id: expect.stringMatching(/^\w+$/), ...emma });

    // A member that is away right now is still listed, by its address.
    const rule = { name: 'Person Emma', src_mac: [PHONE.mac, '99:99:99:99:99:99'], target: 'REJECT', enabled: '1' };
    await setState({ firewallRules: { block_person_a: rule } });
    expect(text()).toContain('Tablet, 99:99:99:99:99:99');
    expect(text()).toContain('Paused with Emma');
    await click(button('▶'));
    expect(savePerson).toHaveBeenLastCalledWith({ id: 'a', ...emma, macs: rule.src_mac, paused: false });

    answer(true);
    await click(button(/^Emma/));
    await click(button('Remove'));
    expect(deletePerson).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  });

  it('show an outcome for a moment, and an error until it is dismissed', async () => {
    vi.useFakeTimers();
    await mount(<NoticeBar />);
    await setState({ notice: { text: 'Kept.', tone: 'info' } });
    expect(text()).toContain('Kept.');
    await act(async () => { vi.advanceTimersByTime(6000); });
    expect(text()).toBe('');
    await setState({ notice: { text: 'Failed.', tone: 'error' } });
    await act(async () => { vi.advanceTimersByTime(60000); });
    expect(text()).toContain('Failed.');
    await click(container.querySelector('[aria-label="Dismiss"]')!);
    expect(text()).toBe('');
  });

  it('offers to keep or undo a pending change, then gives up when time runs out', async () => {
    vi.useFakeTimers();
    const [confirmApply, revertApply, applyExpired] = [vi.fn(), vi.fn(), vi.fn()];
    useStore.setState({
      confirmApply, revertApply, applyExpired,
      pendingApply: { ...PENDING, expiresAt: Date.now() + 65000 },
    });
    await mount(<ApplyBanner />);
    expect(container.textContent).toContain('1:05');

    await click(button(/keep it/));
    expect(confirmApply).toHaveBeenCalledTimes(1);
    await click(button('Undo now'));
    expect(revertApply).toHaveBeenCalledTimes(1);

    await act(async () => { vi.advanceTimersByTime(64000); });
    expect(applyExpired).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(applyExpired).toHaveBeenCalledTimes(1);
    // No ticking on, and no confirming what is over.
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(applyExpired).toHaveBeenCalledTimes(1);
    expect(button(/keep it/).disabled).toBe(true);
  });
});

describe('a poll that brings nothing new for a module', () => {
  it.each<[string, ComponentType, Partial<typeof initialState>]>([
    ['StatusModule', StatusModule, { adblockEnabled: false }],
    ['VpnModule', VpnModule, { uptime: 135 }],
    ['PerformanceModule', PerformanceModule, { uptime: 135 }],
    ['FirewallModule', FirewallModule, { uptime: 135 }],
    ['PeopleModule', PeopleModule, { uptime: 135 }],
    ['DeviceModule', DeviceModule, { uptime: 135 }],
    ['WiFiModule', WiFiModule, { uptime: 135 }],
    ['GuestWifiModule', GuestWifiModule, { uptime: 135, wifiConfig: { ...WIFI, home: { ssid: 'Other' } } }],
    ['AdblockModule', AdblockModule, { uptime: 135 }],
    ['ApplyBanner', ApplyBanner, { uptime: 135 }],
  ])('does not render %s again', async (_name, Module, update) => {
    useStore.setState(FULL);
    const onRender = vi.fn();
    await mount(<Profiler id="module" onRender={onRender}><Module /></Profiler>);
    onRender.mockClear();
    await setState(update);
    expect(onRender).not.toHaveBeenCalled();
  });
});
