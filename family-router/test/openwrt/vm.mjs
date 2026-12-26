// A virtual router. Its internet side reaches this computer at 10.0.2.2, and
// this computer reaches the router's test shell (see files/) at `port`.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

export const startRouter = (disk, port) => {
  let machine;
  const on = () => {
    machine = spawn('qemu-system-x86_64', [
      ...(existsSync('/dev/kvm') ? ['-enable-kvm', '-cpu', 'host'] : ['-cpu', 'max', '-accel', 'tcg,thread=multi']),
      '-smbios', 'type=1,manufacturer=Test,product=Router', '-m', '512', '-smp', '2',
      '-display', 'none', '-monitor', 'none', '-chardev', `file,id=console,path=${disk}.log,append=on`, '-serial', 'chardev:console',
      '-drive', `file=${disk},format=raw,if=virtio,cache=unsafe`,
      // The first card is the cable side, which leads nowhere. The second is the internet.
      '-netdev', `socket,id=lan,udp=127.0.0.1:9,localaddr=127.0.0.1:${port}`, '-device', 'virtio-net-pci,netdev=lan',
      '-netdev', `user,id=wan,hostfwd=tcp:127.0.0.1:${port}-:9999`, '-device', 'virtio-net-pci,netdev=wan',
      // Without KVM, a restart can hang before the kernel. So it is switched off and on.
      '-no-reboot',
    ], { stdio: 'inherit' });
    machine.on('exit', (code) => { if (code === 0) on(); });
  };
  on();

  const sh = async (command, seconds = 60) => (await (await fetch(`http://127.0.0.1:${port}/cgi-bin/sh`, {
    method: 'POST', body: command, signal: AbortSignal.timeout(seconds * 1000),
  })).text()).trim();
  /** Tries until the check returns something, and returns that. */
  const until = async (check, seconds, what) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) {
      try { const value = await check(); if (value) return value; } catch { /* Not up yet. */ }
    }
    throw new Error(`Not in ${seconds} s: ${what}`);
  };
  const bootId = () => sh('cat /proc/sys/kernel/random/boot_id', 5);
  /** Waits for a start other than `before`, and until it is through with it. */
  const booted = async (before) => {
    const id = await until(async () => { const now = await bootId(); return now !== before && now; }, 240, 'a start');
    await until(() => sh('logread | grep -c "init complete"', 5).then(Number), 120, 'the end of the start');
    return id;
  };
  return { sh, until, booted, off: () => machine.kill('SIGKILL') };
};
