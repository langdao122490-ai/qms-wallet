// Build the MV3 extension into dist/ (or QMS_DIST). Host permissions are derived from chains.json.
// E2E-only overrides (optional): QMS_E2E_RPC_URL, QMS_E2E_HISTORY_API replace the QMS Testnet endpoints.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distName = process.env.QMS_DIST || 'dist';
const dist = path.resolve(root, distName);
const minify = process.env.QMS_MINIFY !== '0';
const watch = process.argv.includes('--watch');

const chains = JSON.parse(fs.readFileSync(path.join(root, 'src', 'shared', 'chains.json'), 'utf8'));
const qms = chains.find((c) => c.chainId === 19480);
if (qms && process.env.QMS_E2E_RPC_URL) qms.rpc = [process.env.QMS_E2E_RPC_URL];
if (qms && process.env.QMS_E2E_HISTORY_API) qms.qmsWallet.historyApi = process.env.QMS_E2E_HISTORY_API;

function originPattern(url) {
  const u = new URL(url);
  return `${u.protocol}//${u.host}/*`;
}
const hostPermissions = [...new Set(chains.flatMap((c) => [...c.rpc.map(originPattern), originPattern(c.qmsWallet.historyApi)]))].sort();
// E2E-only: local mock RPC / local bundler builds grant loopback as a host so optional-permission requests resolve without a browser prompt.
if ((process.env.QMS_E2E_RPC_URL || process.env.QMS_ALLOW_LOCALHOST === '1') && !hostPermissions.includes('http://127.0.0.1/*')) hostPermissions.push('http://127.0.0.1/*');
hostPermissions.sort();

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src', 'manifest.json'), 'utf8'));
manifest.host_permissions = hostPermissions;
fs.writeFileSync(path.join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// Override chains.json inside the bundle by writing a generated copy consumed by esbuild's alias.
const generatedDir = path.join(root, '.build-generated');
fs.mkdirSync(generatedDir, { recursive: true });
fs.writeFileSync(path.join(generatedDir, 'chains.json'), JSON.stringify(chains, null, 2) + '\n');

const common = {
  absWorkingDir: root,
  bundle: true,
  platform: 'browser',
  target: ['chrome111'],
  minify,
  sourcemap: false,
  logLevel: 'info',
  define: {
    'process.env.NODE_ENV': '"production"',
    __M3_DEFAULT_BUNDLER__: JSON.stringify(process.env.QMS_M3_BUNDLER_URL ?? ''),
  },
  plugins: [{
    name: 'qms-generated-chains',
    setup(b) {
      b.onResolve({ filter: /^\.\/chains\.json$/ }, () => ({ path: path.join(generatedDir, 'chains.json') }));
    },
  }],
};

const jsBuilds = [
  { entryPoints: ['src/background/index.ts'], outfile: path.join(distName, 'background.js'), format: 'esm' },
  { entryPoints: ['src/content/content.ts'], outfile: path.join(distName, 'content.js'), format: 'iife' },
  { entryPoints: ['src/content/inject.ts'], outfile: path.join(distName, 'inject.js'), format: 'iife' },
  { entryPoints: ['src/popup/main.tsx'], outfile: path.join(distName, 'popup.js'), format: 'iife' },
  { entryPoints: ['src/approval/main.tsx'], outfile: path.join(distName, 'approval.js'), format: 'iife' },
];

for (const file of ['popup.html', 'popup.css', 'approval.html', 'approval.css']) {
  fs.copyFileSync(path.join(root, 'src', file), path.join(dist, file));
}
fs.mkdirSync(path.join(dist, 'icons'), { recursive: true });
for (const file of fs.readdirSync(path.join(root, 'src', 'assets', 'icons'))) {
  fs.copyFileSync(path.join(root, 'src', 'assets', 'icons', file), path.join(dist, 'icons', file));
}

if (watch) {
  const { context } = await import('esbuild');
  for (const options of jsBuilds) await (await context({ ...common, ...options })).watch();
  console.log('Watching... (host permissions/chains.json changes require a restart)');
} else {
  await Promise.all(jsBuilds.map((options) => build({ ...common, ...options })));
  console.log(`Built ${distName}/ (host permissions: ${hostPermissions.join(', ')})`);
}
