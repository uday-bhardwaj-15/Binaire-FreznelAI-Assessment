import os from 'node:os';
import { useEffect, useState } from 'react';
import { Box, Text, useInput, useStdin, useStdout } from 'ink';
import { Graph, Meter, Panel, bytes, heat, na } from './components';
import { SystemMonitor, type Proc } from './system.js';

const SORTS = ['pid', 'name', 'command', 'threads', 'user', 'mem', 'cpu'] as const;
const monitor = new SystemMonitor();

function asTree(list: Proc[]) {
  const ids = new Set(list.map(p => p.pid)), seen = new Set<number>(), out: Proc[] = [];
  const walk = (p: Proc, depth: number) => {
    if (seen.has(p.pid)) return;
    seen.add(p.pid);
    out.push({ ...p, name: '  '.repeat(depth) + (depth ? '└ ' : '') + p.name });
    list.filter(c => c.ppid === p.pid).forEach(c => walk(c, depth + 1));
  };
  list.filter(p => !ids.has(p.ppid) || p.ppid === p.pid).forEach(p => walk(p, 0));
  list.forEach(p => walk(p, 0));
  return out;
}

function useWindowSize() {
  const { stdout } = useStdout();
  const [size, setSize] = useState({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
  useEffect(() => {
    const onResize = () => setSize({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
    stdout.on('resize', onResize);
    return () => { stdout.off('resize', onResize); };
  }, [stdout]);
  return size;
}

const Row = ({ label, value }: { label: string; value: string }) => (
  <Box justifyContent="space-between"><Text>{label}</Text><Text>{value}</Text></Box>
);

export function Dashboard({ onQuit, onLogout }: { onQuit: () => void; onLogout: () => void }) {
  const { columns, rows } = useWindowSize();
  const [, setTick] = useState(0);
  const [ui, setUi] = useState({
    ms: 1500, selected: 0, sort: 6, reverse: false, perCore: false, tree: false, filter: '', typing: false,
    modal: '', target: null as Proc | null, message: '', preset: 0, auto: true, sync: false,
  });
  const set = (patch: Partial<typeof ui>) => setUi(old => ({ ...old, ...patch }));
  const redraw = () => setTick(t => t + 1);

  useEffect(() => monitor.start(ui.ms, redraw), [ui.ms]);
  useEffect(() => { const t = setInterval(redraw, 1000); return () => clearInterval(t); }, []);

  const cpu = monitor.cpu.data, mem = monitor.memory.data, net = monitor.network.data, gpu = monitor.gpu.data;

  // Process list: filter, sort, tree
  const key = SORTS[ui.sort];
  const text = ui.filter.toLowerCase();
  let list = (monitor.processes.data ?? []).filter(p => `${p.pid} ${p.name} ${p.user}`.toLowerCase().includes(text));
  list.sort((a, b) => (typeof a[key] === 'string' ? String(a[key]).localeCompare(String(b[key])) : Number(b[key]) - Number(a[key])));
  if (ui.reverse) list.reverse();
  if (ui.tree) list = asTree(list);
  const selected = Math.max(0, Math.min(ui.selected, list.length - 1));

  // Layout
  const w = columns, h = rows - 1, cores: number[] = cpu?.cores ?? [];
  const topH = Math.max(9, Math.min(h - 18, Math.max(Math.floor(h * 0.32), 7 + Math.ceil(cores.length / 4))));
  const botH = h - topH;
  const leftW = ui.preset === 2 ? 0 : Math.max(44, Math.floor(w * 0.45)), procW = w - leftW;
  const netH = ui.preset === 1 ? 0 : Math.min(botH - 11, Math.max(7, Math.floor(botH * 0.4)));
  const visible = botH - 3;
  const start = Math.max(0, Math.min(selected - Math.floor(visible / 2), list.length - visible));

  const { internal_eventEmitter } = useStdin();
  useEffect(() => {
    if (ui.typing || ui.modal) return;
    const onInput = (data: unknown) => {
      const seq = String(data);
      if (/^(?:\x1b\[H|\x1bOH|\x1b\[1~|\x1b\[7~)$/.test(seq)) set({ selected: 0, message: '' });
      else if (/^(?:\x1b\[F|\x1bOF|\x1b\[4~|\x1b\[8~)$/.test(seq)) set({ selected: Math.max(0, list.length - 1), message: '' });
    };
    internal_eventEmitter?.on('input', onInput);
    return () => { internal_eventEmitter?.off('input', onInput); };
  }, [internal_eventEmitter, ui.typing, ui.modal, list.length]);

  useInput((input, k) => {
    if (ui.typing) {
      if (k.escape) set({ typing: false, filter: '' });
      else if (k.return) set({ typing: false });
      else if (k.backspace || k.delete) set({ filter: ui.filter.slice(0, -1) });
      else setUi(old => ({ ...old, filter: old.filter + input, selected: 0 }));
      return;
    }
    if (ui.modal) {
      if (ui.modal === 'menu' && input === 'l') onLogout();
      else if (ui.modal === 'menu' && input === 'q') onQuit();
      else if (ui.modal === 'kill' && input === 'y') set({ modal: '', message: monitor.processes.kill(ui.target!.pid) });
      else if (k.escape || k.return || input === 'n') set({ modal: '' });
      return;
    }
    const move = (n: number) => set({ selected: Math.max(0, Math.min(list.length - 1, n)), message: '' });
    if (k.upArrow) move(selected - 1);
    else if (k.downArrow) move(selected + 1);
    else if (k.pageUp) move(selected - visible);
    else if (k.pageDown) move(selected + visible);
    else if (k.leftArrow) set({ sort: (ui.sort + SORTS.length - 1) % SORTS.length });
    else if (k.rightArrow) set({ sort: (ui.sort + 1) % SORTS.length });
    else if (k.escape) set({ filter: '' });
    else if (k.return && list[selected]) set({ modal: 'info', target: list[selected] });
    else if (input === 't' && list[selected]) set({ modal: 'kill', target: list[selected] });
    else if (input === 'f') set({ typing: true });
    else if (input === 'r') set({ reverse: !ui.reverse });
    else if (input === 'c') set({ perCore: !ui.perCore });
    else if (input === 'e') set({ tree: !ui.tree });
    else if (input === 'm') set({ modal: 'menu' });
    else if (input === 'p') set({ preset: (ui.preset + 1) % 3 });
    else if (input === 'a') set({ auto: !ui.auto });
    else if (input === 'y') set({ sync: !ui.sync });
    else if (input === 'z') monitor.network.reset();
    else if (input === 'b') monitor.network.switch(-1);
    else if (input === 'n') monitor.network.switch(1);
    else if (input === '+') set({ ms: Math.min(10000, ui.ms + 500) });
    else if (input === '-') set({ ms: Math.max(500, ui.ms - 500) });
    else if (input === 'q') onQuit();
  });

  if (w < 80 || h < 27) return <Text color="yellow">Enlarge terminal to at least 80x28 (now {columns}x{rows})</Text>;

  // CPU panel
  const infoW = 44, graphW = w - 2 - infoW, graphH = topH - 4;
  const coreCols = Math.max(1, Math.ceil(cores.length / (topH - 7)));
  const cellW = Math.floor((infoW - 2) / coreCols);

  // Memory and network
  const memW = Math.floor(leftW / 2), diskW = leftW - memW;
  const bar = (label: string, value: number | null | undefined, total: number, color: string) => (
    <Box justifyContent="space-between">
      <Text>{label.padEnd(6)}</Text><Meter pct={((value ?? 0) / total) * 100} w={memW - 18} color={color} />
      <Text>{bytes(value).padStart(10)}</Text>
    </Box>
  );
  const down = monitor.network.down.values, up = monitor.network.up.values;
  const peak = (data: number[]) => (ui.auto ? Math.max(10240, ...(ui.sync ? [...down, ...up] : data)) : 1048576);
  const netGraphW = leftW - 34, netGraphH = Math.floor((netH - 2) / 2);

  // Process columns
  const wide = procW >= 64, nameW = wide ? 14 : procW - 26;
  const cmdW = procW - nameW - 42;
  const cols = (p: string[]) =>
    ` ${p[1].slice(0, nameW).padEnd(nameW)} ${wide ? `${p[2].slice(0, cmdW).padEnd(cmdW)} ${p[3].padStart(4)} ` : ''}` +
    `${wide ? p[4].slice(0, 9).padEnd(9) + ' ' : ''}${p[5].padStart(9)} ${p[6].padStart(5)}`;
  const heading = ['Pid', 'Program', 'Command', 'Thr', 'User', 'Mem', 'Cpu%'].map((t, i) => (i === ui.sort ? t + (ui.reverse ? '↑' : '↓') : t));
  const t = ui.target;

  return (
    <Box flexDirection="column" width={w} height={h}>
      <Panel w={w} h={topH} color="#6c756c" title="¹cpu ─ ^menu ─ ^preset " mid={` ${new Date().toLocaleTimeString('en-GB')} `}
        right={` BAT ${na(cpu?.battery, '%')} ─ ^- ${ui.ms}ms ^+ `}>
        <Box>
          <Box flexDirection="column" width={graphW}>
            <Graph data={monitor.cpu.history.values} w={graphW} h={Math.ceil(graphH / 2)} color="#d9b85b" />
            <Text color="gray">{'─'.repeat(Math.floor(graphW / 2) - 6)} cpu ▲▼ gpu {'─'.repeat(Math.ceil(graphW / 2) - 6)}</Text>
            <Graph data={monitor.gpu.history.values} w={graphW} h={Math.floor(graphH / 2)} color="#79c276" down />
            <Text color="gray">up {Math.floor(os.uptime() / 86400)}d {new Date(os.uptime() * 1000).toISOString().slice(11, 19)}</Text>
          </Box>
          <Panel w={infoW} h={topH - 2} color="#686870" title={` ${(cpu?.model ?? 'CPU').slice(0, 26)} `}
            right={` ${cpu?.ghz ?? 'N/A'} GHz `} foot={` ${(gpu?.name ?? 'GPU').slice(0, 36)} `}>
            <Box height={1}>
              <Text>CPU </Text>
              <Meter pct={cpu?.total} w={26} />
              <Text> {na(cpu?.total, '%').padStart(4)} {na(cpu?.temp, '°C').padStart(5)}</Text>
            </Box>
            <Box flexWrap="wrap">
              {cores.map((load, i) => (
                <Box key={i} width={cellW} height={1}>
                  <Text>C{String(i).padEnd(3)}</Text>
                  {cellW > 30 && <Meter pct={load} w={cellW - 18} />}
                  <Text color={heat(load)}>{na(load, '%').padStart(4)}</Text>
                  {cellW >= 14 && <Text>{' ' + na(cpu?.temps?.[i], '°C')}</Text>}
                </Box>
              ))}
            </Box>
            <Text>Load AVG: {cpu?.loadAvg?.map((n: number) => n.toFixed(2)).join('  ') ?? 'N/A'}</Text>
            <Box height={1}>
              <Text>GPU </Text>
              <Meter pct={gpu?.load} w={26} />
              <Text> {na(gpu?.load, '%').padStart(4)} {na(gpu?.temp, '°C').padStart(5)}</Text>
            </Box>
          </Panel>
        </Box>
      </Panel>

      <Box>
        {leftW > 0 && (
          <Box flexDirection="column" width={leftW}>
            <Box>
              <Panel w={memW} h={botH - netH} color="#4a7a6e" title="²mem">
                <Row label="Total:" value={bytes(mem?.total)} />
                {bar('Used', mem?.used, mem?.total, '#c95f66')}
                {bar('Avail', mem?.avail, mem?.total, '#6ea86e')}
                {bar('Cache', mem?.cached, mem?.total, '#5a94ab')}
                {bar('Commit', mem?.commit, mem?.limit, '#e0b858')}
                <Row label="GPU Shared:" value="" />
                {bar('Used', mem?.gpuShared, mem?.total, '#8f6fc2')}
                <Row label="Page+Virt:" value={bytes(mem?.swap)} />
                {bar('Used', mem?.swapUsed, mem?.swap, '#7ea86e')}
              </Panel>
              <Panel w={diskW} h={botH - netH} color="#856454" title="disks" right="^io">
                {(monitor.disk.data ?? []).slice(0, Math.floor((botH - netH - 2) / 4)).map(d => (
                  <Box key={d.mount} flexDirection="column">
                    <Row label={d.mount.slice(0, 8)} value={bytes(d.size)} />
                    <Row label="IO" value={d.io == null ? 'N/A' : bytes(d.io) + '/s'} />
                    <Box height={1}>
                      <Text>Free </Text>
                      <Meter pct={100 - d.use} w={diskW - 18} color="#79c276" />
                      <Text> {bytes(d.available)}</Text>
                    </Box>
                    <Box height={1}>
                      <Text>Used </Text>
                      <Meter pct={d.use} w={diskW - 18} />
                      <Text> {bytes(d.used)}</Text>
                    </Box>
                  </Box>
                ))}
              </Panel>
            </Box>
            {netH > 0 && (
              <Panel w={leftW} h={netH} color="#5b5e8c" title={`³net ${net?.ip ?? ''}`}
                right={`s^ync ^auto ^zero <^b ${(net?.name ?? 'N/A').slice(0, 8)} ^n>`}>
                <Box>
                  <Box flexDirection="column" width={netGraphW}>
                    <Graph data={down} w={netGraphW} h={netGraphH} max={peak(down)} color="#7c8be0" />
                    <Graph data={up} w={netGraphW} h={netH - 2 - netGraphH} max={peak(up)} color="#c764b0" down />
                  </Box>
                  <Box flexDirection="column" width={32} paddingLeft={1}>
                    <Row label={`▼ ${bytes(net?.rx)}/s`} value={`(${na(net && net.rx * 8)} bitps)`} />
                    <Row label="▼ Total" value={bytes(net?.rxTotal)} />
                    <Row label={`▲ ${bytes(net?.tx)}/s`} value={`(${na(net && net.tx * 8)} bitps)`} />
                    <Row label="▲ Total" value={bytes(net?.txTotal)} />
                  </Box>
                </Box>
              </Panel>
            )}
          </Box>
        )}

        <Panel w={procW} h={botH} color="#7d566a"
          title={`⁴proc ^filter${ui.typing || ui.filter ? `: ${ui.filter}${ui.typing ? '_' : ''}` : ''} `}
          right={wide ? `per-^core ^reverse tr^ee < ${key} >` : `< ${key} >`}
          foot={ui.message || (wide ? '↑↓ select ─ ⏎ info ─ ^terminate ' : '⏎ info ─ ^terminate ')} count={` ${list.length ? selected + 1 : 0}/${list.length} `}>
          {ui.modal === 'menu' && <Text>{'MENU\n\nl  logout\nq  quit\nEsc  close\n\n←→ sort  f filter  r reverse\nc per-core  e tree  p preset\nb/n network  a auto  y sync  z zero\n+/- refresh rate  t terminate'}</Text>}
          {ui.modal === 'kill' && <Text color="yellow">Terminate {t!.name.replace(/^[ └]+/, '')} (pid {t!.pid})? y / n</Text>}
          {ui.modal === 'info' && <Text>{`PID: ${t!.pid}   Parent: ${t!.ppid}\nName: ${t!.name}\nUser: ${t!.user}\nThreads: ${t!.threads ?? 'N/A'}\nMemory: ${bytes(t!.mem)}\nCommand: ${t!.command}\n\nEsc to close`}</Text>}
          {!ui.modal && <>
            <Text bold wrap="truncate">{heading[0].padStart(7)}{cols(heading)}</Text>
            {list.slice(start, start + visible).map((p, i) => (
              <Text key={p.pid} wrap="truncate" inverse={start + i === selected}>
                <Text color="#67a9c4">{String(p.pid).padStart(7)}</Text>
                {cols(['', p.name, p.command, String(p.threads ?? '-'), p.user, bytes(p.mem),
                  (ui.perCore ? p.cpu * cores.length : p.cpu).toFixed(1)])}
              </Text>
            ))}
          </>}
        </Panel>
      </Box>
    </Box>
  );
}
