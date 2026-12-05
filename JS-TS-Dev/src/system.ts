import os from 'node:os';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import si from 'systeminformation';

const isWin = process.platform === 'win32';
const CRITICAL = /^(system|smss|csrss|wininit|services|lsass|winlogon|svchost|dwm)$/i;

export class PowerShell {
  private child?: ChildProcessWithoutNullStreams;
  private queue: Promise<unknown> = Promise.resolve();

  query(command: string): Promise<any[]> {
    const result = this.queue.then(() => this.send(command));
    this.queue = result;
    return result;
  }

  private open() {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', '-'], { windowsHide: true });
    child.on('error', () => { });
    child.on('close', () => { if (this.child === child) this.child = undefined; });
    child.stdin.on('error', () => { });
    child.stderr.resume();
    child.stdout.setEncoding('utf8');
    child.stdin.write('[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference="SilentlyContinue"\n');
    return child;
  }


  private send(command: string): Promise<any[]> {
    const child = (this.child ??= this.open());
    return new Promise(resolve => {
      let out = '';
      const finish = (json = '') => {
        clearTimeout(timer);
        child.stdout.off('data', read);
        child.off('close', fail);
        try { resolve([JSON.parse(json)].flat()); } catch { resolve([]); }
      };
      const read = (chunk: string) => {
        out = (out + chunk).replace(/\x1b\[[?\d;]*[a-z]/gi, ''); // drop terminal control codes
        const end = out.search(/^__END__/m);
        if (end >= 0) finish(out.slice(0, end).trim());
      };
      const fail = () => finish();
      const timer = setTimeout(() => { child.kill(); this.child = undefined; fail(); }, 15000);
      child.stdout.on('data', read);
      child.once('close', fail);
      child.stdin.write(`try { ${command} | ConvertTo-Json -Depth 3 -Compress } catch {}; '__END__'\n`);
    });
  }
}

const shell = new PowerShell();
if (isWin) {
  si.powerShellStart();
  process.on('exit', () => si.powerShellRelease());
}
const cim = (query: string) => (isWin ? shell.query(query) : Promise.resolve([]));
const perf = (name: string) => cim(`Get-CimInstance Win32_PerfFormattedData_${name}`);


class History {
  private items: number[] = [];
  private count = 0;
  constructor(private size = 400) { }
  add(value: number) { this.items[this.count++ % this.size] = value; }
  get values() {
    const head = this.count > this.size ? this.count % this.size : 0;
    return [...this.items.slice(head), ...this.items.slice(0, head)];
  }
}

abstract class Collector<T> {
  data?: T;
  private busy = false;
  constructor(readonly every = 1) { }
  protected abstract read(): Promise<T>;
  async poll() {
    if (this.busy) return;
    this.busy = true;
    try { this.data = await this.read(); } catch { }
    this.busy = false;
  }
}


class SensorCollector extends Collector<any> {
  protected async read() {
    const [temp, speed, battery] = await Promise.all([si.cpuTemperature(), si.cpuCurrentSpeed(), si.battery()]);
    let main: number | undefined = temp.main > 0 ? temp.main : undefined;
    if (main === undefined) {
      const zones = (await perf('Counters_ThermalZoneInformation'))
        .map(z => (z.HighPrecisionTemperature > 1000 ? z.HighPrecisionTemperature / 10 : z.Temperature) - 273.15)
        .filter(c => c > 0 && c < 150);
      if (zones.length) main = zones.reduce((a, b) => a + b, 0) / zones.length;
    }
    return { temp: main, temps: temp.cores, ghz: speed.avg || null, battery: battery.hasBattery ? battery.percent : null };
  }
}

class CpuCollector extends Collector<any> {
  history = new History();
  private model = '';
  private avg?: number[];
  private stamp = Date.now();
  constructor(private sensors: SensorCollector) { super(); }

  protected async read() {
    this.model ||= os.cpus()[0].model.trim();
    const load = await si.currentLoad();
    this.history.add(load.currentLoad);
    return {
      temps: [], ...this.sensors.data, model: this.model, total: load.currentLoad,
      cores: load.cpus.map(c => c.load), loadAvg: isWin ? this.estimateLoad(load.currentLoad) : os.loadavg(),
    };
  }

  private estimateLoad(percent: number) {
    const now = (percent / 100) * os.cpus().length, seconds = (Date.now() - this.stamp) / 1000;
    this.stamp = Date.now();
    this.avg = [60, 300, 900].map((span, i) => {
      const old = this.avg?.[i] ?? now;
      return old + (now - old) * (1 - Math.exp(-seconds / span));
    });
    return this.avg;
  }
}

class MemoryCollector extends Collector<any> {
  protected async read() {
    const [m, [win], gpu] = await Promise.all([si.mem(), perf('PerfOS_Memory'), perf('GPUPerformanceCounters_GPUAdapterMemory')]);
    const cached = win ? win.ModifiedPageListBytes + win.StandbyCacheCoreBytes + win.StandbyCacheNormalPriorityBytes + win.StandbyCacheReserveBytes : m.buffcache;
    return {
      total: m.total, used: m.total - m.available, avail: m.available, cached,
      commit: win?.CommittedBytes, limit: win?.CommitLimit,
      gpuShared: gpu.length ? gpu.reduce((sum, g) => sum + g.SharedUsage, 0) : null,
      swap: m.swaptotal, swapUsed: m.swapused,
    };
  }
}

class DiskCollector extends Collector<any[]> {
  protected async read() {
    const [disks, io] = await Promise.all([si.fsSize(), perf('PerfDisk_LogicalDisk')]);
    return disks.filter(d => d.size > 0).map(d => ({ ...d, io: io.find(i => i.Name === d.mount)?.DiskBytesPersec }));
  }
}

class NetworkCollector extends Collector<any> {
  down = new History();
  up = new History();
  private index = 0;
  private zero = [0, 0];
  private raw = [0, 0];
  private nics: any[] = [];
  private polls = 0;

  switch(step: number) { this.index += step; this.down = new History(); this.up = new History(); this.zero = [0, 0]; }
  reset() { this.zero = this.raw; }

  protected async read() {
    if (this.polls++ % 20 === 0) {
      this.nics = [await si.networkInterfaces()].flat().filter(n => !n.internal && n.ip4)
        .sort((a, b) => Number(b.default) - Number(a.default));
    }
    const count = this.nics.length;
    const nic = this.nics[((this.index % count) + count) % count];
    const [s] = await si.networkStats(nic.iface);
    const rx = Math.max(0, s.rx_sec || 0), tx = Math.max(0, s.tx_sec || 0);
    this.raw = [s.rx_bytes, s.tx_bytes];
    this.down.add(rx);
    this.up.add(tx);
    return { name: nic.iface, ip: nic.ip4, rx, tx, rxTotal: s.rx_bytes - this.zero[0], txTotal: s.tx_bytes - this.zero[1] };
  }
}

class GpuCollector extends Collector<any> {
  history = new History();
  private card?: any;

  protected async read() {

    if (!this.card || this.card.utilizationGpu != null) this.card = (await si.graphics()).controllers[0];
    const engines = await perf('GPUPerformanceCounters_GPUEngine');
    const sums: Record<string, number> = {};
    for (const e of engines) {
      const type = e.Name.replace(/^pid_\d+_|eng_\d+_/g, '');
      sums[type] = (sums[type] ?? 0) + e.UtilizationPercentage;
    }
    const load = this.card?.utilizationGpu ?? (engines.length ? Math.min(100, Math.max(...Object.values(sums))) : null);
    if (load != null) this.history.add(load);
    return { name: this.card?.model ?? 'N/A', load, temp: this.card?.temperatureGpu };
  }
}

export interface Proc { pid: number; ppid: number; name: string; command: string; threads: number | null; user: string; mem: number; cpu: number }

class ProcessCollector extends Collector<Proc[]> {
  private times = new Map<number, number>();
  private users = new Map<number, string>();
  private stamp = Date.now();

  protected async read(): Promise<Proc[]> {
    if (!isWin) {
      const { list } = await si.processes();
      return list.map(p => ({ pid: p.pid, ppid: p.parentPid, name: p.name, command: p.command, threads: null, user: p.user, mem: p.memRss * 1024, cpu: p.cpu }));
    }
    const rows = await cim('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,ThreadCount,WorkingSetSize,KernelModeTime,UserModeTime');
    if (!rows.length) throw new Error('No process data');
    await this.lookupUsers(rows.map(r => r.ProcessId));
    const now = Date.now(), span = (now - this.stamp) * 10_000 * os.cpus().length; // 100ns units
    this.stamp = now;
    return rows.filter(r => r.ProcessId).map(r => {
      const time = Number(r.KernelModeTime) + Number(r.UserModeTime);
      const cpu = Math.max(0, ((time - (this.times.get(r.ProcessId) ?? time)) / span) * 100);
      this.times.set(r.ProcessId, time);
      return {
        pid: r.ProcessId, ppid: r.ParentProcessId, name: r.Name.replace(/\.exe$/i, ''),
        command: (r.CommandLine ?? r.Name).replace(/\s+/g, ' '), threads: r.ThreadCount,
        user: this.users.get(r.ProcessId) ?? '', mem: Number(r.WorkingSetSize), cpu,
      };
    });
  }


  private async lookupUsers(pids: number[]) {
    const fresh = pids.filter(id => id && !this.users.has(id)).slice(0, 25);
    if (!fresh.length) return;
    fresh.forEach(id => this.users.set(id, 'N/A'));
    const filter = fresh.map(id => `ProcessId=${id}`).join(' OR ');
    const found = await cim(`Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { @{ id=$_.ProcessId; user=(Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User } }`);
    found.forEach(f => f.user && this.users.set(f.id, f.user));
  }

  kill(pid: number) {
    const name = this.data?.find(p => p.pid === pid)?.name ?? '';
    if (pid <= 4 || pid === process.pid || pid === process.ppid || (isWin && CRITICAL.test(name))) return 'Protected process';
    try { process.kill(pid); return `Terminated ${pid}`; } catch (e: any) { return `Failed: ${e.code}`; }
  }
}

export class SystemMonitor {
  private sensors = new SensorCollector(4);
  cpu = new CpuCollector(this.sensors);
  memory = new MemoryCollector(2);
  disk = new DiskCollector(4);
  network = new NetworkCollector();
  gpu = new GpuCollector(2);
  processes = new ProcessCollector(2);


  start(ms: number, onChange: () => void) {
    const all = [this.sensors, this.cpu, this.memory, this.disk, this.network, this.gpu, this.processes];
    const timers = all.map(c => {
      const run = () => c.poll().then(onChange);
      run();
      return setInterval(run, ms * c.every);
    });
    return () => timers.forEach(clearInterval);
  }
}
