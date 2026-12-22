// @vitest-environment happy-dom
import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useStore } from '../store/useStore';
import { StatusModule } from './StatusModule';

const initial = useStore.getState();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => useStore.setState(initial, true));

it('skips unrelated store updates and still renders current stats and reboot action', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  let commits = 0;
  try {
    useStore.setState({ uptime: 0, trafficHistory: [] });
    await act(async () => {
      root.render(<Profiler id="status" onRender={() => { commits++; }}><StatusModule /></Profiler>);
    });
    const mounted = commits;
    for (let i = 0; i < 20; i++) {
      await act(async () => { useStore.setState({ adblockEnabled: i % 2 === 0 }); });
    }
    expect(commits - mounted).toBe(0);

    await act(async () => { useStore.setState({ uptime: 65 }); });
    expect(container.textContent).toContain('0d 0h 1m 5s');
    await act(async () => { useStore.setState({ trafficHistory: [{ time: '00:00', rx: 16, tx: 8 }] }); });
    expect(container.querySelector('.stat-rx')?.textContent).toBe('16 MB');
    expect(container.querySelector('.traffic-line-rx')?.getAttribute('points')).toBe('0,0');
    expect(container.querySelector('.traffic-line-tx')?.getAttribute('points')).toBe('0,50');
    const rebootRouter = vi.fn(async () => {});
    await act(async () => { useStore.setState({ rebootRouter }); });
    await act(async () => { container.querySelector('button')?.click(); });
    expect(rebootRouter).toHaveBeenCalledOnce();
  } finally {
    await act(async () => { root.unmount(); });
  }
});
