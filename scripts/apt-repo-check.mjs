// The apt package list: apt takes a good one, sees an update in it, and refuses
// one that was changed after signing. Uses a tiny stand-in package, a throwaway
// key and apt folders of its own, so nothing on this computer is touched.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const has = (bin) => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0;
const missing = ['dpkg-deb', 'apt-ftparchive', 'apt-get', 'gpg'].filter((b) => !has(b));
if (missing.length) { console.log(`skipped: needs ${missing.join(', ')}`); process.exit(0); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-apt-check-'));
const at = (...p) => path.join(dir, ...p);
const env = { ...process.env, GNUPGHOME: at('gpg'), LC_ALL: 'C' };
const run = (bin, args, extra = {}) => execFileSync(bin, args, { env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
let passed = 0;
const ok = (what, fn) => { fn(); passed++; console.log(`PASS ${what}`); };

try {
  fs.mkdirSync(at('gpg'), { mode: 0o700 });
  fs.mkdirSync(at('pkg', 'DEBIAN'), { recursive: true });
  fs.writeFileSync(at('pkg', 'DEBIAN', 'control'), 'Package: conn\nVersion: 9.9.9\nArchitecture: amd64\nMaintainer: Test <test@example.com>\nDescription: stand-in\n');
  run('dpkg-deb', ['--root-owner-group', '-b', at('pkg'), at('conn.deb')]);
  run('gpg', ['--batch', '--quiet', '--passphrase', '', '--quick-gen-key', 'conn-check', 'ed25519', 'sign', '1d']);
  const build = (tag) => run('bash', [path.join(root, 'scripts/apt-repo.sh'), at('conn.deb'), tag, 'conn-check', at('good')]);
  build('v9.9.9');

  const apt = (repo) => {
    const s = at(`state-${repo}`);
    for (const d of ['state', 'lists/partial', 'cache/archives/partial']) fs.mkdirSync(path.join(s, d), { recursive: true });
    fs.writeFileSync(path.join(s, 'status'), 'Package: conn\nStatus: install ok installed\nVersion: 9.9.8\nArchitecture: amd64\nMaintainer: Test <test@example.com>\nDescription: stand-in\n\n');
    fs.writeFileSync(path.join(s, 's.list'), `deb [arch=amd64 signed-by=${at('good', 'conn.asc')}] file:${at(repo)} stable main\n`);
    fs.writeFileSync(path.join(s, 'apt.conf'), `Dir::Etc::sourcelist "${s}/s.list"; Dir::Etc::sourceparts "/dev/null"; Dir::State "${s}/state"; Dir::State::Lists "${s}/lists"; Dir::State::status "${s}/status"; Dir::Cache "${s}/cache"; Dir::Log "${s}"; APT::Architecture "amd64"; APT::Sandbox::User "";\n`);
    const conf = { env: { ...env, APT_CONFIG: path.join(s, 'apt.conf') }, encoding: 'utf8' };
    const update = spawnSync('apt-get', ['update'], conf);
    return { said: update.stdout + update.stderr, code: update.status, upgrade: spawnSync('apt-get', ['-s', 'upgrade'], conf).stdout };
  };
  const changed = (name, file, from, to) => {
    fs.cpSync(at('good'), at(name), { recursive: true });
    const f = at(name, 'dists/stable', file);
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(text.includes(from), `${file} has ${from}`);
    fs.writeFileSync(f, text.replace(from, to));
    if (file.endsWith('Packages')) fs.rmSync(`${f}.gz`);
  };

  ok('apt takes the list and sees the update', () => {
    const r = apt('good');
    assert.equal(r.code, 0, r.said);
    assert.match(r.upgrade, /Inst conn \[9\.9\.8\] \(9\.9\.9/);
  });
  ok('a list changed after signing is refused', () => {
    changed('forged', 'InRelease', 'Origin: Conn', 'Origin: Evil');
    const r = apt('forged');
    assert.match(r.said, /BADSIG|signatures were invalid/);
    assert.doesNotMatch(r.upgrade, /Inst conn/);
  });
  ok('a package entry changed after signing is refused', () => {
    changed('swapped', 'main/binary-amd64/Packages', 'Version: 9.9.9', 'Version: 9.9.7');
    const r = apt('swapped');
    assert.notEqual(r.code, 0);
    assert.doesNotMatch(r.upgrade, /Inst conn/);
  });
  ok('a tag that is not the package version is refused', () => assert.throws(() => build('v9.9.8'), /but the tag is v9\.9\.8/));
  ok('the site sends the package path on to the GitHub release', () => {
    const file = fs.readFileSync(at('good/dists/stable/main/binary-amd64/Packages'), 'utf8').match(/^Filename: (.+)$/m)[1];
    assert.equal(file, 'pool/v9.9.9/conn-9.9.9-amd64.deb');
    const [from, to] = fs.readFileSync(path.join(root, 'site/_redirects'), 'utf8').trim().split(/\s+/);
    const m = `/apt/${file}`.match(new RegExp(`^${from.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`));
    assert.ok(m, 'the redirect matches');
    assert.equal(to.replace(/:(tag|file)/g, (_, k) => m.groups[k]), 'https://github.com/umarbashirr/Conn/releases/download/v9.9.9/conn-9.9.9-amd64.deb');
  });
  ok('the list in site/apt is signed by the key beside it, and matches its hashes', () => {
    const live = path.join(root, 'site/apt');
    const home = { GNUPGHOME: at('gpg-live') };
    fs.mkdirSync(home.GNUPGHOME, { mode: 0o700 });
    run('gpg', ['--batch', '--quiet', '--import', path.join(live, 'conn.asc')], home);
    const signed = run('gpg', ['--batch', '--quiet', '--trust-model', 'always', '--decrypt', path.join(live, 'dists/stable/InRelease')], home);
    const list = fs.readFileSync(path.join(live, 'dists/stable/main/binary-amd64/Packages'));
    assert.ok(signed.includes(createHash('sha256').update(list).digest('hex')));
  });
  console.log(`${passed} passed`);
} finally {
  for (const home of ['gpg', 'gpg-live']) if (fs.existsSync(at(home))) spawnSync('gpgconf', ['--homedir', at(home), '--kill', 'all']);
  fs.rmSync(dir, { recursive: true, force: true });
}
