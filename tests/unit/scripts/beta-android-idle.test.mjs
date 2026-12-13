import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCounters, assessIdle, parsePowerEstimate, parsePowerWindow } from '../../../scripts/dev/beta-android-idle.mjs';

const line = (tid, name, ticks, start = 123) =>
  `${tid} (${name}) R 1 2 3 4 5 6 7 8 9 10 ${ticks} 20 0 0 0 0 0 0 ${start} 1000 10`;
function sample(seconds, extra = {}) {
  return {
    uptime: 900 + seconds, process: { id: 1200, start: 123, ticks: 600 + 2 * seconds },
    summary: { id: 1222, start: 126, ticks: 120 + seconds },
    uidState: 'FOREGROUND_SERVICE', wakefulness: 'Asleep', powered: false,
    temperatureC: 31.1, thermalStatus: 0, powerWindow: '2026-01-01-12-00-00', ...extra,
  };
}
const options = { hz: 100, cores: 8, duration: 600, interval: 300, scene: 'screen-off' };
const measure = (...samples) => assessIdle(samples, options);

test('Android counters use the task stat for summary, independent of process names with spaces', () => {
  const raw = [
    '400.25 60.32', line(1200, 'app (QA)', 50), line(1200, 'app UI', 5),
    line(1250, 'exomind-beta-sc', 16), line(1222, 'exomind-beta-su', 21, 126),
    '4 (FOREGROUND_SERVICE)', '  mWakefulness=Asleep', 'Thermal Status: 2',
    '  AC powered: false', '  USB powered: true', '  Wireless powered: false',
    '  temperature: 315', '  level: 97', '  unrelated private value',
  ].join('\n');
  const result = parseCounters(raw, 1200);
  assert.equal(result.process.ticks, 70);
  assert.deepEqual(result.summary, { id: 1222, start: 126, ticks: 41 });
  assert.equal(result.temperatureC, 31.5);
  assert.equal(result.powered, true);
  assert.equal(result.uidState, 'FOREGROUND_SERVICE');
  assert.ok(!JSON.stringify(result).includes('private value'));
  assert.throws(() => parseCounters(raw.replace('exomind-beta-su', 'other'), 1200));
  assert.throws(() => parseCounters(raw + '\n' + line(1252, 'exomind-beta-su', 5), 1200));
});

test('uses measured uptime, keeps process and thread denominators distinct, and gates sustained load', () => {
  const report = measure(sample(0), sample(300), sample(601));
  assert.equal(report.processCorePercent, 2);
  assert.equal(report.machinePercent, 0.25);
  assert.equal(report.summaryCorePercent, 1);
  assert.equal(report.elapsedSeconds, 601);
  assert.equal(report.cpuVerdict, 'over-budget');
  assert.equal(report.energyVerdict, 'unavailable');
  const quiet = [0, 300, 600].map(seconds => sample(seconds, {
    process: { id: 1200, start: 123, ticks: 600 + seconds },
    summary: { id: 1222, start: 126, ticks: 120 },
  }));
  assert.equal(measure(...quiet).cpuVerdict, 'within-budget');
});

test('no pass for a restart, counter rollback, missing samples, short run or mixed screen state', () => {
  for (const middle of [
    sample(300, { summary: { id: 1222, start: 300, ticks: 123 } }),
    sample(300, { process: { id: 1200, start: 123, ticks: 5 } }),
    sample(300, { process: { id: 1201, start: 123, ticks: 900 } }),
    sample(300, { wakefulness: 'Awake' }),
    sample(300, { uidState: 'TOP' }), sample(0), sample(599),
  ]) assert.equal(measure(sample(0), middle, sample(600)).cpuVerdict, 'invalid');
  assert.equal(measure(sample(0), sample(600)).cpuVerdict, 'invalid');
  assert.equal(assessIdle([sample(0),sample(30)], {...options,duration:30,interval:30}).cpuVerdict, 'diagnostic');
});

test('charging, missing readings or reset prevent an energy delta while CPU remains visible', () => {
  assert.equal(parsePowerWindow('  Start clock time: 2026-01-01-12-00-00\n'), '2026-01-01-12-00-00');
  assert.equal(parsePowerWindow('Total run time: 1h'), null);
  assert.equal(parsePowerEstimate('    UID u0a348: 2.87 fgs: 2.84 ( cpu=2.87 )', 10348), 2.87);
  assert.equal(parsePowerEstimate('    UID u0a348: 2.87 fgs: 2.84', 10349), null);
  const window = [sample(0, { uidMah: 3 }), sample(300), sample(600, { uidMah: 4 })];
  assert.equal(measure(...window).uidEstimatedMah, 1);
  for (const powered of [true, null]) {
    const report = measure(window[0], sample(300, { powered }), window[2]);
    assert.equal(report.uidEstimatedMah, null);
    assert.equal(report.summaryCorePercent, 1);
  }
  assert.equal(measure(window[0], window[1], sample(600, { uidMah: 1 })).uidEstimatedMah, null);
  for (const powerWindow of [null, '2026-01-01-12-01-00']) {
    assert.equal(measure(window[0], window[1], sample(600, { uidMah: 4, powerWindow })).uidEstimatedMah, null);
  }
});

test('attributes only stable thread lifetimes and withholds arbitrary thread names', () => {
  const window = [0, 300, 600].map(seconds => {
    const counters = parseCounters([
      `${seconds + 900} 60.32`, line(1200, 'app', 580 + 2 * seconds),
      line(1222, 'exomind-beta-su', 100 + seconds), line(1301, 'tokio-rt-worker', 10 + seconds / 2),
      line(1302, 'private-title', seconds, 124 + seconds),
      '4 (FOREGROUND_SERVICE)', '  mWakefulness=Asleep',
    ].join('\n'), 1200);
    assert.ok(!JSON.stringify(counters).includes('private-title'));
    return counters;
  });
  const result = measure(...window);
  assert.equal(result.threadCorePercent.async, 0.5);
  assert.equal(result.threadCorePercent.summary, 1);
  assert.equal(result.unattributedCorePercent, 0.5);
  assert.equal(measure(window[0], { ...window[1], probeMs: 151000 }, window[2]).cpuVerdict, 'invalid');
  assert.equal(measure(window[0], window[1], { ...window[2], process: { ...window[2].process, ticks: 610 } }).cpuVerdict, 'invalid');
});
