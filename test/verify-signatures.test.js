'use strict';

// scripts/verify-signatures.ps1 is the gate between a signed release build and
// the upload. These tests fill a fake dist folder with copies of node.exe
// (signed and timestamped) and break one thing at a time. A fake extractor
// stands in for 7-Zip, which the real run uses to read the uninstaller.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'verify-signatures.ps1');
const SIGNED = process.execPath;
// Signed, but by someone else than node.exe.
const FOREIGN = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'dotnet', 'dotnet.exe');
const UNSIGNED = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(512)]);

const APP = 'win-unpacked/Command Center.exe';
const DLL = 'win-unpacked/ffmpeg.dll';
const NATIVE = 'win-unpacked/resources/app.asar.unpacked/node_modules/pty/pty.node';
const SETUP = 'Command Center Setup 1.0.0.exe';
const PORTABLE = 'Command Center 1.0.0.exe';

const options = { skip: process.platform !== 'win32' && 'Authenticode needs Windows' };

/** Runs the script on a signed dist folder with `changes` (path → bytes, or null to leave out). */
function verify(t, changes = {}, { uninstaller = SIGNED } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  for (const rel of [APP, DLL, NATIVE, SETUP, PORTABLE, ...Object.keys(changes)]) {
    const file = path.join(dist, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (changes[rel] === null) fs.rmSync(file, { force: true });
    else if (changes[rel]) fs.writeFileSync(file, changes[rel]);
    else fs.copyFileSync(SIGNED, file);
  }
  fs.writeFileSync(path.join(dist, 'win-unpacked', 'resources.pak'), 'not a program');

  const sevenZip = path.join(root, 'fake7z.cmd');
  fs.writeFileSync(
    sevenZip,
    '@echo off\r\nset "out=%~3"\r\n' +
      'if defined FAKE_UNINSTALLER copy /y "%FAKE_UNINSTALLER%" "%out:~2%\\Uninstall Command Center.exe" >nul\r\n'
  );
  const env = { ...process.env, FAKE_UNINSTALLER: uninstaller || '' };
  // Inherited from a pwsh parent, this breaks module loading in powershell.exe.
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  const run = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
      '-DistDir', dist, '-SevenZip', sevenZip],
    { env, encoding: 'utf8' }
  );
  return { status: run.status, output: run.stdout + run.stderr };
}

test('passes when everything is signed by the same signer', options, (t) => {
  const { status, output } = verify(t);
  assert.equal(status, 0, output);
  assert.match(output, /6 files signed/);
});

for (const [what, rel] of [['app exe', APP], ['DLL', DLL], ['native module', NATIVE],
  ['installer', SETUP], ['portable exe', PORTABLE]]) {
  test(`fails on an unsigned ${what}`, options, (t) => {
    const { status, output } = verify(t, { [rel]: UNSIGNED });
    assert.equal(status, 1, output);
    assert.ok(output.includes(path.basename(rel)), output);
  });
}

test('fails on an unsigned uninstaller', options, (t) => {
  const bad = path.join(os.tmpdir(), `cc-unsigned-${process.pid}.exe`);
  fs.writeFileSync(bad, UNSIGNED);
  t.after(() => fs.rmSync(bad, { force: true }));
  const { status, output } = verify(t, {}, { uninstaller: bad });
  assert.equal(status, 1, output);
  assert.match(output, /Uninstall Command Center\.exe/);
});

test('fails on a file signed by someone else', { skip: options.skip || (!fs.existsSync(FOREIGN) && 'no dotnet.exe') }, (t) => {
  const { status, output } = verify(t, { [DLL]: fs.readFileSync(FOREIGN) });
  assert.equal(status, 1, output);
  assert.match(output, /ffmpeg\.dll: signed by/);
});

for (const [what, rel] of [['app exe', APP], ['installer', SETUP], ['portable exe', PORTABLE]]) {
  test(`fails when the ${what} is missing`, options, (t) => {
    const { status, output } = verify(t, { [rel]: null });
    assert.equal(status, 1, output);
    assert.match(output, /not found/);
  });
}

test('fails when the installer holds no uninstaller', options, (t) => {
  const { status, output } = verify(t, {}, { uninstaller: null });
  assert.equal(status, 1, output);
  assert.match(output, /uninstaller not found/i);
});
