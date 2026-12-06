'use strict';
// Runs a Minecraft server process: console I/O, resource limits, live stats and player tracking.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');

const isWin = process.platform === 'win32';
const MAX_LOG_LINES = 2000;

const PRIORITIES = {
  low: os.constants.priority.PRIORITY_LOW,
  belowNormal: os.constants.priority.PRIORITY_BELOW_NORMAL,
  normal: os.constants.priority.PRIORITY_NORMAL,
  aboveNormal: os.constants.priority.PRIORITY_ABOVE_NORMAL,
  high: os.constants.priority.PRIORITY_HIGH,
};

/** Aikar's G1GC flags, the standard tuning recommended by PaperMC. */
function aikarFlags(maxMB) {
  const big = maxMB >= 12 * 1024;
  return [
    '-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200',
    '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC', '-XX:+AlwaysPreTouch',
    `-XX:G1NewSizePercent=${big ? 40 : 30}`, `-XX:G1MaxNewSizePercent=${big ? 50 : 40}`,
    `-XX:G1HeapRegionSize=${big ? '16M' : '8M'}`, `-XX:G1ReservePercent=${big ? 15 : 20}`,
    '-XX:G1HeapWastePercent=5', '-XX:G1MixedGCCountTarget=4',
    `-XX:InitiatingHeapOccupancyPercent=${big ? 20 : 15}`, '-XX:G1MixedGCLiveThresholdPercent=90',
    '-XX:G1RSetUpdatingPauseIntervalPercent=5', '-XX:SurvivorRatio=32', '-XX:+PerfDisableSharedMem',
    '-XX:MaxTenuringThreshold=1', '-Dusing.aikars.flags=https://mcflags.emc.gs', '-Daikars.new.flags=true',
  ];
}

function buildArgs(profile) {
  const max = Math.max(512, Number(profile.memoryMaxMB) || 2048);
  const min = Math.min(max, Math.max(256, Number(profile.memoryMinMB) || 1024));
  const args = [`-Xms${min}M`, `-Xmx${max}M`];
  if (profile.jvmPreset === 'aikar') args.push(...aikarFlags(max));
  if (profile.extraJvmArgs) args.push(...String(profile.extraJvmArgs).split(/\s+/).filter(Boolean));
  args.push('-jar', profile.jar, 'nogui');
  return args;
}

class ServerProcess extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this.state = 'stopped';
    this.child = null;
    this.log = [];
    this.players = new Set();
    this.stats = null;
    this.monitor = null;
    this.stopRequested = false;
    this.startedAt = null;
  }

  status() {
    return {
      id: this.id,
      state: this.state,
      pid: this.child ? this.child.pid : null,
      players: [...this.players],
      stats: this.stats,
      startedAt: this.startedAt,
    };
  }

  setState(state) {
    this.state = state;
    this.emit('status', this.status());
  }

  pushLine(line, stream = 'out') {
    const entry = { t: Date.now(), line, stream };
    this.log.push(entry);
    if (this.log.length > MAX_LOG_LINES) this.log.splice(0, this.log.length - MAX_LOG_LINES);
    this.emit('line', entry);
    this.parseLine(line);
  }

  parseLine(line) {
    if (this.state === 'starting' && /Done \([\d.,]+s\)!/.test(line)) this.setState('running');
    let m = line.match(/:\s(?:\[[^\]]*\]\s)?([A-Za-z0-9_.]{2,16}) joined the game/);
    if (m) { this.players.add(m[1]); this.emit('status', this.status()); return; }
    m = line.match(/:\s(?:\[[^\]]*\]\s)?([A-Za-z0-9_.]{2,16}) left the game/);
    if (m) { this.players.delete(m[1]); this.emit('status', this.status()); }
  }

  start(profile, javaPath) {
    if (this.child) throw new Error('Server is already running');
    if (!profile.jar || !fs.existsSync(path.join(profile.dir, profile.jar))) {
      throw new Error('Server jar is missing. Use "Reinstall server jar" in Settings.');
    }
    const args = buildArgs(profile);
    this.stopRequested = false;
    this.players.clear();
    this.stats = null;
    this.startedAt = Date.now();
    this.pushLine(`[Launcher] Starting ${profile.name} with ${profile.memoryMaxMB} MB max RAM`, 'sys');
    this.pushLine(`[Launcher] ${javaPath} ${args.join(' ')}`, 'sys');
    this.setState('starting');

    const child = spawn(javaPath, args, { cwd: profile.dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    let buf = { out: '', err: '' };
    const onData = (stream) => (d) => {
      buf[stream] += d.toString();
      const lines = buf[stream].split(/\r?\n/);
      buf[stream] = lines.pop();
      for (const l of lines) this.pushLine(l, stream);
    };
    child.stdout.on('data', onData('out'));
    child.stderr.on('data', onData('err'));
    child.stdin.on('error', () => {});
    child.on('error', (err) => {
      this.pushLine(`[Launcher] Failed to start Java: ${err.message}`, 'sys');
    });
    child.on('exit', (code, signal) => {
      clearTimeout(this.killTimer);
      this.stopMonitor();
      this.child = null;
      this.players.clear();
      this.stats = null;
      const crashed = !this.stopRequested && code !== 0;
      this.pushLine(`[Launcher] Server stopped (exit code ${code ?? signal}).`, 'sys');
      this.setState('stopped');
      this.emit('exit', { code, crashed });
      if (crashed && profile.autoRestart) {
        this.pushLine('[Launcher] Auto-restart is on. Restarting in 10 seconds...', 'sys');
        this.restartTimer = setTimeout(() => {
          try { this.start(profile, javaPath); } catch (e) { this.pushLine(`[Launcher] ${e.message}`, 'sys'); }
        }, 10000);
      }
    });

    if (child.pid) {
      this.applyLimits(child.pid, profile);
      this.startMonitor(child.pid);
    }
  }

  applyLimits(pid, profile) {
    const pri = PRIORITIES[profile.cpuPriority];
    if (pri !== undefined && profile.cpuPriority !== 'normal') {
      try {
        os.setPriority(pid, pri);
        this.pushLine(`[Launcher] CPU priority set to ${profile.cpuPriority}.`, 'sys');
      } catch (e) {
        this.pushLine(`[Launcher] Could not set CPU priority (${e.message}). "High" may need admin rights.`, 'sys');
      }
    }
    const total = os.cpus().length;
    const cores = Number(profile.cpuCores) || 0;
    if (cores > 0 && cores < total) {
      // Limit the process to the first N logical processors.
      const mask = (2n ** BigInt(cores)) - 1n;
      if (isWin) {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `(Get-Process -Id ${pid}).ProcessorAffinity = [IntPtr]${mask.toString()}`],
        { windowsHide: true }, (err) => {
          this.pushLine(err ? `[Launcher] Could not limit CPU cores: ${err.message}` : `[Launcher] Limited to ${cores} of ${total} CPU threads.`, 'sys');
        });
      } else {
        execFile('taskset', ['-p', mask.toString(16), String(pid)], (err) => {
          if (!err) this.pushLine(`[Launcher] Limited to ${cores} of ${total} CPU threads.`, 'sys');
        });
      }
    }
  }

  startMonitor(pid) {
    const cores = os.cpus().length;
    let last = null;
    const report = (cpuMs, memBytes) => {
      const now = Date.now();
      let cpu = 0;
      if (last) cpu = Math.max(0, Math.min(100, ((cpuMs - last.cpuMs) / (now - last.t)) * 100 / cores));
      last = { cpuMs, t: now };
      this.stats = { cpu: Math.round(cpu * 10) / 10, memoryMB: Math.round(memBytes / 1048576) };
      this.emit('status', this.status());
    };
    if (isWin) {
      // One long-lived PowerShell loop instead of spawning a process every tick.
      const script = `while ($true) { $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if (-not $p) { break }; ` +
        `[Console]::Out.WriteLine(('{0} {1}' -f [long]$p.TotalProcessorTime.TotalMilliseconds, $p.WorkingSet64)); Start-Sleep -Seconds 2 }`;
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
      ps.stdout.on('data', (d) => {
        for (const l of d.toString().trim().split(/\r?\n/)) {
          const [c, m] = l.trim().split(/\s+/).map(Number);
          if (Number.isFinite(c) && Number.isFinite(m)) report(c, m);
        }
      });
      ps.on('error', () => {});
      this.monitor = { stop: () => ps.kill() };
    } else if (fs.existsSync(`/proc/${pid}/stat`)) {
      const tick = 100; // USER_HZ
      const timer = setInterval(() => {
        try {
          const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
          const cpuMs = ((Number(stat[11]) + Number(stat[12])) / tick) * 1000;
          const rss = Number(stat[21]) * 4096;
          report(cpuMs, rss);
        } catch { /* process gone */ }
      }, 2000);
      this.monitor = { stop: () => clearInterval(timer) };
    }
  }

  stopMonitor() {
    if (this.monitor) this.monitor.stop();
    this.monitor = null;
  }

  command(cmd) {
    if (!this.child) throw new Error('Server is not running');
    this.pushLine(`> ${cmd}`, 'cmd');
    this.child.stdin.write(`${cmd}\n`);
  }

  stop(timeoutMs = 60000) {
    clearTimeout(this.restartTimer);
    if (!this.child) return;
    this.stopRequested = true;
    this.setState('stopping');
    try { this.child.stdin.write('stop\n'); } catch { /* ignore */ }
    this.killTimer = setTimeout(() => this.kill(), timeoutMs);
  }

  kill() {
    clearTimeout(this.restartTimer);
    if (!this.child) return;
    this.stopRequested = true;
    this.pushLine('[Launcher] Force-killing the server process.', 'sys');
    this.child.kill('SIGKILL');
  }

  waitForExit() {
    if (!this.child) return Promise.resolve();
    return new Promise((r) => this.once('exit', r));
  }
}

module.exports = { ServerProcess, buildArgs, aikarFlags };
