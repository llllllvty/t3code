// Windows OpenSSH can invoke cmd.exe. Use a single double-quoted argument
// without shell interpolation, leaving stdin exclusively for the tar stream.
const install = `
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const [version, expected] = process.argv.slice(1);
const root = path.join(require('node:os').homedir(), '.t3', 'runtime');
const target = path.join(root, 'ssh-win-' + version);
fs.mkdirSync(root, { recursive: true });
const stage = fs.mkdtempSync(path.join(root, '.ssh-install-'));
const archive = path.join(stage, 'server.tar.gz');
const payload = path.join(stage, 'payload');
const hash = require('node:crypto').createHash('sha256');
async function install() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Expected Windows x64');
  const output = fs.createWriteStream(archive, { flags: 'wx' });
  process.stdin.on('data', chunk => hash.update(chunk));
  await pipeline(process.stdin, output);
  if (hash.digest('hex') !== expected) throw Error('SSH server archive checksum mismatch');
  fs.mkdirSync(payload);
  cp.execFileSync('tar.exe', ['-xzf', archive, '-C', payload]);
  const cli = path.join(payload, 'apps/server/dist/bin.mjs');
  const actual = cp.execFileSync(process.execPath, [cli, '--version'], {encoding:'utf8'}).trim();
  if (actual !== 't3 v' + version) throw Error('Unexpected SSH server version: ' + actual);
  fs.renameSync(payload, target);
}
install().finally(() => fs.rmSync(stage, {recursive:true, force:true}));
`.replaceAll("\n", " ");

export function windowsInstallCommand(version: string, sha256: string) {
  if (!/^[0-9a-f]{64}$/u.test(sha256) || !/^[0-9][0-9A-Za-z.-]*$/u.test(version)) {
    throw new Error("Invalid Windows SSH bundle arguments");
  }
  return ["node", "-e", `"${install}"`, version, sha256];
}

// A native process check is required because MSYS and Node use different PID
// namespaces. Only the previous managed server for this desktop may be retired.
export const windowsUpgradeScript = (targetVersion: string) => String.raw`
if [ -n "$LAUNCHER_ID" ] && [ "$(cat "$STATE_DIR/launcher" 2>/dev/null || true)" = "$LAUNCHER_ID" ] &&
   RUNTIME="$("$RUNNER_NEXT" __ssh-helper runtime-port "$DEFAULT_RUNTIME_FILE")"; then
  set -- $RUNTIME
  node --no-warnings - "$DEFAULT_RUNTIME_FILE" "$1" '${targetVersion}'  <<'T3_UPGRADE'
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const [file, pidText, target] = process.argv.slice(2);
const runtime = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const pid = Number(pidText);
const before = runtime();
if (!Number.isSafeInteger(pid) || pid <= 0 || before.pid !== pid) throw Error('SSH server changed');
const base = path.join(require('node:os').homedir(), '.t3').replaceAll('\\', '/');
const version = before.serverVersion;
if (!/^\d+\.\d+\.\d+$/u.test(version) || before.host !== '127.0.0.1') process.exit(0);
if (!/^\d+\.\d+\.\d+$/u.test(target) || version.localeCompare(target, 'en', {numeric:true}) >= 0) process.exit(0);
const cli = base + '/runtime/ssh-win-' + version + '/apps/server/dist/bin.mjs';
const command = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  '(Get-CimInstance Win32_Process -Filter "ProcessId=' + pid + '").CommandLine'],
  {encoding:'utf8', timeout:10000}).trim().replaceAll('\\', '/');
const expected = cli + ' serve --host 127.0.0.1 --port ' + before.port + ' --no-browser --base-dir ' + base;
if (!/^("[^"]*\/node\.exe"|\S*\/node\.exe) /i.test(command) || !command.endsWith(' ' + expected)) process.exit(0);
const {DatabaseSync} = require('node:sqlite');
const database = path.join(path.dirname(file), 'statev2.sqlite');
fs.accessSync(database);
const db = new DatabaseSync(database);
try {
  // Exclude new task writes between the final idle check and process exit.
  db.exec('BEGIN IMMEDIATE');
  const active = db.prepare("SELECT 1 FROM orchestration_v2_projection_runs WHERE status IS NULL OR status NOT IN ('completed','failed','interrupted','cancelled','canceled','aborted','stopped','succeeded','rolled_back') LIMIT 1").get();
  const background = db.prepare("SELECT 1 FROM orchestration_v2_projection_provider_threads WHERE json_array_length(payload_json,'$.pendingBackgroundTasks') > 0 LIMIT 1").get();
  if (active || background) throw Error('SSH update deferred until running tasks and background commands finish. Retry when idle.');
  const current = runtime();
  if (current.pid !== pid || current.serverVersion !== version) throw Error('SSH server changed');
  process.kill(pid);
} finally {
  db.close();
}
T3_UPGRADE
fi
`;
