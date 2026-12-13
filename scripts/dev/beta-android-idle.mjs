import { execFileSync } from 'node:child_process';
import { closeSync, openSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const packageName = 'com.exomind.app';
const scenes = ['foreground', 'background', 'screen-off'];
const minimumSeconds = 600;
const round = value => Math.round(value * 1000) / 1000;

function parseStat(line) {
  const match = /^(\d+) \((.*)\) \S (.+)$/.exec(line);
  if (!match) return null;
  const fields = match[3].trim().split(/\s+/);
  const start = Number(fields[18]);
  const ticks = Number(fields[10]) + Number(fields[11]);
  if (![ticks, start].every(value => Number.isSafeInteger(value) && value >= 0)) throw Error('Invalid /proc stat');
  return { name: match[2], data: { id: Number(match[1]), start, ticks } };
}

function classifyThread(name, id, pid) {
  if (id === pid) return 'main';
  if (['exomind-beta-su', 'exomind-beta-summary'].includes(name)) return 'summary';
  if (name === 'exomind-beta-sc') return 'scheduler';
  if (name === 'tokio-rt-worker') return 'async';
  if (/^(Chrome_|ThreadPool|CrRenderer|Compositor|VizCompositor|RenderThread)/.test(name)) return 'render';
  return 'other';
}

export function parseCounters(raw, pid) {
  const lines = raw.trim().split(/\r?\n/);
  const uptime = Number(lines[0].split(/\s+/)[0]);
  const process = parseStat(lines[1])?.data;
  const tasks = lines.slice(2).map(parseStat).filter(Boolean)
    .map(({ name, data }) => ({ ...data, group: classifyThread(name, data.id, pid) }));
  const workers = tasks.filter(entry => entry.group === 'summary');
  if (!Number.isFinite(uptime) || process?.id !== pid || workers.length !== 1) throw Error('Missing or ambiguous process or summary thread');
  const power = [...raw.matchAll(/^\s*(AC|USB|Wireless|Dock) powered: (true|false)\s*$/gm)];
  const powered = power.some(entry => entry[2] === 'true') ? true
    : ['AC', 'USB', 'Wireless'].every(source => power.some(entry => entry[1] === source)) ? false : null;
  const number = pattern => {
    const value = pattern.exec(raw)?.[1];
    return value === undefined ? null : Number(value);
  };
  const temperature = number(/^\s*temperature:\s*(-?\d+)\s*$/m);
  return {
    uptime, process, summary: { id: workers[0].id, start: workers[0].start, ticks: workers[0].ticks }, powered, tasks,
    uidState: /^\s*\d+ \(([A-Z_]+)\)\s*$/m.exec(raw)?.[1] ?? null,
    wakefulness: /mWakefulness=(\w+)/.exec(raw)?.[1] ?? null,
    thermalStatus: number(/^Thermal Status:\s*(\d+)/m),
    temperatureC: temperature === null ? null : temperature / 10,
    batteryLevel: number(/^\s*level:\s*(\d+)\s*$/m),
  };
}

export function parsePowerEstimate(text, uid) {
  const user = Math.floor(uid / 100000);
  const app = uid % 100000 - 10000;
  const row = new RegExp(`^\\s*UID u${user}a${app}:\\s+(\\d+(?:\\.\\d+)?)\\b`, 'm').exec(text);
  return row ? Number(row[1]) : null;
}

export function parsePowerWindow(text) {
  return /^\s*Start clock time:\s*(\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d)\s*$/m.exec(text)?.[1] ?? null;
}

function sceneMatches(sample, scene) {
  if (!sample.uidState || !sample.wakefulness) return false;
  const top = sample.uidState === 'TOP';
  if (scene === 'screen-off') return !top && ['Asleep', 'Dozing'].includes(sample.wakefulness);
  return sample.wakefulness === 'Awake' && (scene === 'foreground' ? top : !top);
}

export function assessIdle(samples, { hz, cores, duration, interval, scene }) {
  if (!scenes.includes(scene) || ![hz, cores, duration, interval].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw Error('Invalid observation settings');
  }
  const first = samples[0];
  const last = samples.at(-1);
  const elapsed = (last?.uptime ?? 0) - (first?.uptime ?? 0);
  const invalid = new Set();
  const groupTicks = new Map();
  if (samples.length !== Math.ceil(duration / interval) + 1 || elapsed < duration - 0.5) invalid.add('incomplete-window');
  for (const [index, current] of samples.entries()) {
    if (!sceneMatches(current, scene)) invalid.add('scene-changed');
    if (current.probeMs > interval * 500) invalid.add('slow-probe');
    const previous = samples[index - 1];
    if (!previous) continue;
    const seconds = current.uptime - previous.uptime;
    if (!(seconds > 0 && seconds <= interval * 1.2 + 1)) invalid.add('sampling-gap');
    for (const key of ['process', 'summary']) {
      const before = previous[key], after = current[key];
      if (before.id !== after.id || before.start !== after.start) invalid.add('identity-changed');
      if (after.ticks < before.ticks) invalid.add('counter-reset');
      if (after.ticks - before.ticks > (seconds + 0.2) * hz * (key === 'process' ? cores : 1)) invalid.add('invalid-cpu-time');
    }
    const prior = new Map(previous.tasks?.map(task => [task.id, task]));
    for (const task of current.tasks ?? []) {
      const saved = prior.get(task.id);
      if (!saved || saved.start !== task.start || saved.group !== task.group || saved.ticks > task.ticks) continue;
      groupTicks.set(task.group, (groupTicks.get(task.group) ?? 0) + task.ticks - saved.ticks);
    }
  }
  if (last && last.summary.ticks - first.summary.ticks > last.process.ticks - first.process.ticks + 2) invalid.add('invalid-summary-time');
  const budget = { processCorePercent: scene === 'foreground' ? 5 : 2, summaryCorePercent: 0.5, minimumSeconds };
  if (invalid.size) return { cpuVerdict: 'invalid', reasons: [...invalid], budget, energyVerdict: 'unavailable', uidEstimatedMah: null };
  const percent = key => 100 * (last[key].ticks - first[key].ticks) / hz / elapsed;
  const processCore = percent('process'), summaryCore = percent('summary');
  const charging = samples.some(sample => sample.powered !== false);
  const usable = !charging && first.powerWindow && first.powerWindow === last.powerWindow
    && Number.isFinite(first.uidMah) && Number.isFinite(last.uidMah) && last.uidMah >= first.uidMah;
  const threadCorePercent = Object.fromEntries([...groupTicks].map(([group, ticks]) => [group, round(100 * ticks / hz / elapsed)]));
  const attributed = [...groupTicks.values()].reduce((sum, ticks) => sum + ticks, 0);
  const within = processCore < budget.processCorePercent && summaryCore < budget.summaryCorePercent;
  return {
    elapsedSeconds: round(elapsed), processCorePercent: round(processCore), summaryCorePercent: round(summaryCore),
    machinePercent: round(processCore / cores), budget, threadCorePercent,
    unattributedCorePercent: round(Math.max(0, processCore - 100 * attributed / hz / elapsed)),
    cpuVerdict: duration < minimumSeconds ? 'diagnostic' : within ? 'within-budget' : 'over-budget',
    peakThermalStatus: samples.some(sample => sample.thermalStatus != null)
      ? Math.max(...samples.map(sample => sample.thermalStatus ?? -1)) : null,
    energyVerdict: usable ? 'android-uid-estimate' : charging ? 'power-connected-or-unknown' : 'unavailable',
    uidEstimatedMah: usable ? round(last.uidMah - first.uidMah) : null,
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    serial: { type: 'string' }, scene: { type: 'string' }, out: { type: 'string' },
    seconds: { type: 'string', default: '600' }, interval: { type: 'string', default: '15' },
    'apk-sha256': { type: 'string' },
  } });
  const { serial, scene, out } = values;
  const duration = Number(values.seconds), interval = Number(values.interval);
  if (!serial || !out || !scenes.includes(scene) || !Number.isInteger(duration) || duration < 30 || duration > 3600
    || !Number.isInteger(interval) || interval < 5 || interval > 60 || interval > duration
    || !/^[0-9a-f]{64}$/.test(values['apk-sha256'] ?? '')) {
    throw Error('Use --serial <device> --scene foreground|background|screen-off --apk-sha256 <digest> --out <new.json> [--seconds 600 --interval 15]');
  }
  const shell = command => execFileSync('adb', ['-s', serial, 'shell', command], {
    timeout: 15000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const positive = value => {
    if (!/^[1-9]\d*$/.test(value ?? '')) throw Error('Missing device counter or single process');
    return Number(value);
  };
  const pid = positive(shell(`pidof ${packageName}`));
  const uid = positive(/^package:com\.exomind\.app uid:(\d+)$/m.exec(shell(`cmd package list packages -U ${packageName}`))?.[1]);
  const version = shell(`dumpsys package ${packageName}`).match(/versionName=(0\.6\.0-beta\d+)\b/)?.[1];
  const digest = shell(`pm path ${packageName} | cut -d: -f2 | xargs sha256sum`).split(/\s+/)[0];
  if (digest !== values['apk-sha256'] || !version) throw Error('Installed APK identity mismatch');
  const settings = {
    hz: positive(shell('getconf CLK_TCK')), cores: positive(shell('getconf _NPROCESSORS_ONLN')), duration, interval, scene,
  };
  const estimate = () => {
    try {
      const stats = shell(`dumpsys batterystats --charged ${packageName}`);
      return { uidMah: parsePowerEstimate(stats, uid), powerWindow: parsePowerWindow(stats) };
    } catch { return { uidMah: null, powerWindow: null }; }
  };
  const output = openSync(out, 'wx', 0o600);
  const samples = [];
  const report = { version: 2, packageName, appVersion: version, apkSha256: digest, settings, startedAt: new Date().toISOString(), samples };
  try {
    const startMah = estimate();
    const started = performance.now();
    for (let tick = 0; tick <= Math.ceil(duration / interval); tick++) {
      const at = Math.min(tick * interval, duration) * 1000;
      await delay(Math.max(0, started + at - performance.now()));
      const probeStarted = performance.now();
      const raw = shell(`cat /proc/uptime; run-as ${packageName} sh -c 'cat /proc/${pid}/stat /proc/${pid}/task/*/stat'; am get-uid-state ${uid}; dumpsys power | grep mWakefulness=; dumpsys thermalservice | grep '^Thermal Status:'; dumpsys battery | grep -E 'powered:|temperature:|level:'`);
      const sample = parseCounters(raw, pid);
      sample.probeMs = Math.round(performance.now() - probeStarted);
      samples.push(sample);
      if (tick === 0) Object.assign(sample, startMah);
      if (!sceneMatches(sample, scene) || sample.process.start !== samples[0].process.start) break;
      if (at === duration * 1000) Object.assign(sample, estimate());
    }
    report.result = assessIdle(samples, settings);
  } catch {
    report.result = { cpuVerdict: 'invalid', reasons: ['probe-failed'], energyVerdict: 'unavailable' };
  } finally {
    for (const sample of samples) {
      delete sample.tasks;
      delete sample.powerWindow;
    }
    report.finishedAt = new Date().toISOString();
    writeFileSync(output, JSON.stringify(report, null, 2));
    closeSync(output);
  }
  console.log(JSON.stringify(report.result));
  if (['invalid', 'over-budget'].includes(report.result.cpuVerdict)) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message.startsWith('Use --') ? error.message : 'Could not confirm the selected device, APK or output path');
    process.exitCode = 1;
  });
}
