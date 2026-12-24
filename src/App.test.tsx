// @vitest-environment happy-dom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { AdblockModule } from './components/AdblockModule';
import { ApplyBanner } from './components/ApplyBanner';
import { DeviceModule } from './components/DeviceModule';
import { PeopleModule } from './components/PeopleModule';
import { DEFAULT_BEDTIME } from './utils/people';
import { FirewallModule } from './components/FirewallModule';
import { WiFiModule } from './components/WiFiModule';
import { useStore } from './store/useStore';

/** What the user sees and presses, on the real store with its actions stubbed. */

const initialState = useStore.getState();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;

const mount = (element: ReactElement) => act(async () => { root.render(element); });
const button = (label: string | RegExp) => {
  const found = [...container.querySelectorAll('button')].find((b) =>
    typeof label === 'string' ? b.textContent!.trim() === label : label.test(b.textContent!));
  if (!found) throw new Error(`No button ${label} in: ${container.textContent}`);
  return found;
};
const click = (target: Element) => act(async () => { (target as HTMLElement).click(); });
const type = (placeholder: string, value: string) => act(async () => {
  const input = container.querySelector<HTMLInputElement>(`input[placeholder^="${placeholder}"]`)!;
  // React tracks the value it last set, so go through the native setter.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

const PENDING = { summary: 'Test change', expiresAt: Date.now() + 90000, timeout: 90 };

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

  it('keeps the dashboard on screen when a later poll fails', { timeout: 15000 }, async () => {
    useStore.setState({ wifiConfig: {}, error: 'Router is away', routerPass: '' });
    await mount(<App />);
    expect(container.textContent).toContain('Router is away');
    // Two of the modules load lazily and hold back the rest until they arrive.
    await vi.waitFor(() => act(async () => {
      expect(container.textContent).toContain('Adblock Settings');
    }), { timeout: 10000 });
  });
});

describe('controls', () => {
  it('saves an edited WiFi network to its own section', async () => {
    const updateWifi = vi.fn();
    useStore.setState({
      updateWifi,
      wifiConfig: {
        radio0: {} as never,
        wifinet7: { ssid: 'Home', key: 'password123', disabled: '0', device: 'radio1' },
      },
    });
    await mount(<WiFiModule />);
    expect(container.querySelectorAll('.wifi-section')).toHaveLength(1);
    expect(container.textContent).toContain('5GHz');
    expect(container.querySelector('img')!.src).toMatch(/^data:image/);

    await click(button('Edit'));
    await type('SSID', 'Home 2');
    await click(button('Save'));

    expect(updateWifi).toHaveBeenCalledWith('wifinet7', 'Home 2', 'password123');
  });

  it('adds a port forward from the form', async () => {
    const addFirewallRule = vi.fn();
    useStore.setState({
      addFirewallRule,
      firewallRules: {
        cfg1: { '.type': 'defaults' },
        nas: { name: 'NAS', src_dport: '8080', dest_ip: '192.168.1.5', dest_port: '80', target: 'DNAT' },
      },
    });
    await mount(<FirewallModule />);
    expect(container.querySelectorAll('.rule-card')).toHaveLength(1);
    expect(container.textContent).toContain('WAN:8080 → 192.168.1.5:80');

    await click(container.querySelector('.btn-icon')!);
    await type('Rule Name', 'Game');
    await type('External Port', '27015');
    await type('Internal IP', '192.168.1.9');
    await type('Internal Port', '27016');
    await click(button('Add Rule'));

    expect(addFirewallRule).toHaveBeenCalledWith({
      name: 'Game', src_dport: '27015', dest_ip: '192.168.1.9', dest_port: '27016',
      src: 'wan', dest: 'lan', proto: 'tcp', target: 'DNAT',
    });
  });

  it('switches adblock and shows which way it is', async () => {
    const toggleAdblock = vi.fn();
    useStore.setState({ toggleAdblock, adblockEnabled: true });
    await mount(<AdblockModule />);
    expect(container.textContent).toContain('Adblock Active');
    await click(button('Disable Adblock'));
    expect(toggleAdblock).toHaveBeenCalledTimes(1);
  });

  it('pauses, resumes and schedules the device on that row', async () => {
    const toggleDeviceInternet = vi.fn();
    const setDeviceBedtime = vi.fn();
    useStore.setState({
      toggleDeviceInternet, setDeviceBedtime,
      devices: [
        { hostname: 'Phone', ip: '192.168.1.2', mac: '00:11:22:33:44:55' },
        { hostname: '', ip: '192.168.1.3', mac: 'aa:bb:cc:dd:ee:ff' },
      ],
      firewallRules: { block_aabbccddeeff: { target: 'REJECT', enabled: '1' } },
    });
    await mount(<DeviceModule />);
    expect(container.textContent).toContain('Unknown Device');

    await click(button('⏸'));
    expect(toggleDeviceInternet).toHaveBeenLastCalledWith('00:11:22:33:44:55', true);
    await click(button('▶'));
    expect(toggleDeviceInternet).toHaveBeenLastCalledWith('aa:bb:cc:dd:ee:ff', false);

    await click(container.querySelector('.device-info')!);
    await click(button('Enable Bedtime'));
    expect(setDeviceBedtime).toHaveBeenLastCalledWith('00:11:22:33:44:55', DEFAULT_BEDTIME);
  });

  it('shows a saved bedtime and lets the user change its days or turn it off', async () => {
    const setDeviceBedtime = vi.fn();
    useStore.setState({
      setDeviceBedtime,
      devices: [{ hostname: 'Phone', ip: '192.168.1.2', mac: '00:11:22:33:44:55' }],
      firewallRules: {
        bedtime_001122334455: { start_time: '22:30', stop_time: '23:59:59', weekdays: 'Fri Sat', enabled: '1' },
        late_bedtime_001122334455: { start_time: '00:00:00', stop_time: '08:00', weekdays: 'Sat Sun', enabled: '1' },
      },
    });
    await mount(<DeviceModule />);
    expect(container.textContent).toContain('22:30-08:00 Fri Sat');

    await click(container.querySelector('.device-info')!);
    await click(button('Sat'));
    await click(button('Save Bedtime'));
    expect(setDeviceBedtime).toHaveBeenLastCalledWith('00:11:22:33:44:55', { start: '22:30', stop: '08:00', days: ['Fri'] });
    await click(button('Disable Bedtime'));
    expect(setDeviceBedtime).toHaveBeenLastCalledWith('00:11:22:33:44:55', null);
  });

  it('adds, pauses and removes a person', async () => {
    const savePerson = vi.fn();
    const deletePerson = vi.fn();
    useStore.setState({
      savePerson, deletePerson,
      devices: [
        { hostname: 'Tablet', ip: '192.168.1.2', mac: '00:11:22:33:44:55' },
        { hostname: 'TV', ip: '192.168.1.3', mac: 'aa:bb:cc:dd:ee:ff' },
      ],
      firewallRules: {},
    });
    await mount(<><PeopleModule /><DeviceModule /></>);
    await click(button('Add a person'));
    expect(button('Save').disabled).toBe(true);
    const name = container.querySelector<HTMLInputElement>('.person-name input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Emma');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(container.querySelector('.person-option input')!);
    await click(button('Save'));
    const emma = { name: 'Emma', macs: ['00:11:22:33:44:55'], paused: false, bedtime: null };
    expect(savePerson).toHaveBeenLastCalledWith({ id: expect.stringMatching(/^\w+$/), ...emma });

    // A member that is away right now is still listed, by its address.
    const rule = { name: 'Person Emma', src_mac: ['00:11:22:33:44:55', '99:99:99:99:99:99'], target: 'REJECT', enabled: '1' };
    await act(async () => { useStore.setState({ firewallRules: { block_person_a: rule } }); });
    expect(container.textContent).toContain('Tablet, 99:99:99:99:99:99');
    expect(container.textContent).toContain('Paused with Emma');
    await click(button('▶'));
    expect(savePerson).toHaveBeenLastCalledWith({ id: 'a', ...emma, macs: rule.src_mac, paused: false });

    vi.stubGlobal('confirm', () => true);
    await click(container.querySelector('.people .device-info')!);
    await click(button('Remove'));
    expect(deletePerson).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  });

  it('blocks further changes while one is unconfirmed', async () => {
    useStore.setState({
      pendingApply: PENDING,
      devices: [{ hostname: 'Phone', ip: '192.168.1.2', mac: '00:11:22:33:44:55' }],
    });
    await mount(<><AdblockModule /><DeviceModule /></>);
    expect(button(/Adblock/).disabled).toBe(true);
    expect(button('⏸').disabled).toBe(true);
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
    expect(applyExpired).toHaveBeenCalled();
  });
});
