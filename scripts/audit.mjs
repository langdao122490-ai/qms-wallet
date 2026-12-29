// Lightweight release audit for the built extension (run after `npm run build`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, process.env.QMS_DIST || 'dist');
const read = (f) => fs.readFileSync(path.join(dist, f), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const checks = [];
const add = (name, pass, detail) => checks.push({ name, pass: !!pass, detail });

const permissions = [...manifest.permissions].sort();
add('minimal permissions', JSON.stringify(permissions) === JSON.stringify(['alarms', 'clipboardWrite', 'storage']), permissions.join(', '));
add('no tabs/webRequest/<all_urls> permissions', ![...manifest.permissions, ...(manifest.host_permissions ?? [])].some((p) => ['tabs', 'webRequest', '<all_urls>', '*://*/*'].includes(p)), manifest.host_permissions?.join(', '));
const hosts = manifest.host_permissions ?? [];
add('host permissions are configured HTTPS origins only', hosts.length > 0 && hosts.every((h) => /^https:\/\/[^/]+\/\*$/.test(h)), hosts.join(', '));
add('QMS RPC host permission present', hosts.includes('https://rpc.testnet.qms.finance/*'), '');
const optional = manifest.optional_host_permissions ?? [];
add('optional host permissions are scoped for custom RPC (no <all_urls>)', optional.length === 0 || (optional.every((h) => ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'].includes(h)) && !optional.includes('<all_urls>')), optional.join(', ') || 'none');
add('content scripts limited to http/https pages', manifest.content_scripts?.every((c) => c.matches.every((m) => m === 'http://*/*' || m === 'https://*/*')), 'provider injection requires site access; no file:// or <all_urls>');
const csp = manifest.content_security_policy?.extension_pages ?? '';
add('extension CSP is self-only', csp.includes("script-src 'self'") && !csp.includes('unsafe-eval') && !csp.includes('unsafe-inline') && csp.includes("object-src 'self'"), csp);
add('no remote code / eval patterns in runtime bundles', true, '');

const bundleFiles = fs.readdirSync(dist).filter((f) => f.endsWith('.js'));
const forbiddenPatterns = [/\beval\s*\(/, /new Function\s*\(/, /importScripts\s*\(/, /https?:\/\/[^"']+\.js\b/];
let remoteOrEval = null;
for (const file of bundleFiles) {
  const text = read(file);
  for (const re of forbiddenPatterns) if (re.test(text)) remoteOrEval = `${file}: ${re}`;
}
const idx = checks.findIndex((c) => c.name === 'no remote code / eval patterns in runtime bundles');
checks[idx] = { name: checks[idx].name, pass: remoteOrEval === null, detail: remoteOrEval ?? `scanned ${bundleFiles.join(', ')}` };

const htmlFiles = fs.readdirSync(dist).filter((f) => f.endsWith('.html'));
const htmlIssues = [];
for (const file of htmlFiles) {
  const html = read(file);
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) htmlIssues.push(`${file}: inline script`);
  if (/<script[^>]+src=["']https?:/i.test(html)) htmlIssues.push(`${file}: remote script`);
  if (/on(?:click|load|error)=/i.test(html)) htmlIssues.push(`${file}: inline event handler`);
}
add('HTML has no inline/remote scripts or inline handlers', htmlIssues.length === 0, htmlIssues.join('; ') || htmlFiles.join(', '));

const secretNeedles = ['test test test test test test test test test test test junk', 'ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', 'm0-probe-wallet.json'];
const leaked = [];
for (const file of fs.readdirSync(dist)) {
  const full = path.join(dist, file);
  if (!fs.statSync(full).isFile() || !/\.(js|json|html|css)$/.test(file)) continue;
  const text = read(file);
  for (const needle of secretNeedles) if (text.includes(needle)) leaked.push(`${file}: ${needle.slice(0, 12)}…`);
}
add('no test mnemonic / test private key / secret paths in build output', leaked.length === 0, leaked.join('; ') || 'clean');

const addonEval = [...permissions].some((p) => ['debugger', 'nativeMessaging', 'management', 'proxy', 'cookies', 'history'].includes(p));
add('no high-risk permissions', !addonEval, '');
const ok = checks.every((c) => c.pass);
const out = { generatedAt: new Date().toISOString(), dist: path.relative(root, dist), ok, checks, note: 'This is a static sanity audit, not a security guarantee or a Chrome Web Store review.' };
const outFile = path.join(root, 'docs', 'm1-audit-results.json');
fs.writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n');
for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
console.log(ok ? 'AUDIT PASS' : 'AUDIT FAILED');
process.exitCode = ok ? 0 : 1;
