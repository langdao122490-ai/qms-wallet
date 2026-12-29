// Packages dist/ into a Chrome Web Store zip with manifest.json at the archive root. No external dependencies.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, process.env.QMS_DIST || 'dist');
const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
const artifacts = path.join(root, 'artifacts');
fs.mkdirSync(artifacts, { recursive: true });
const outFile = path.join(artifacts, `qms-wallet-${manifest.version}.zip`);

function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push({ full, rel: path.relative(base, full).split(path.sep).join('/') });
  }
  return out;
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const files = walk(dist).filter((f) => !f.rel.endsWith('.map') && !f.rel.split('/').includes('.secrets'));
if (!files.some((f) => f.rel === 'manifest.json')) throw new Error('dist/manifest.json missing at archive root');
const chunks = [];
const central = [];
let offset = 0;
for (const file of files) {
  const raw = fs.readFileSync(file.full);
  const name = Buffer.from(file.rel, 'utf8');
  const crc = crc32(raw);
  const compressed = zlib.deflateRawSync(raw, { level: 9 });
  const useDeflate = compressed.length < raw.length;
  const data = useDeflate ? compressed : raw;
  const method = useDeflate ? 8 : 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
  local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  chunks.push(local, name, data);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(method, 10);
  cd.writeUInt16LE(0, 12); cd.writeUInt16LE(0x21, 14); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(raw.length, 24);
  cd.writeUInt16LE(name.length, 28); cd.writeUInt16LE(0, 30); cd.writeUInt16LE(0, 32); cd.writeUInt16LE(0, 34); cd.writeUInt16LE(0, 36);
  cd.writeUInt32LE(0, 38); cd.writeUInt32LE(offset, 42);
  central.push(cd, name);
  offset += local.length + name.length + data.length;
}
const centralSize = central.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
const zip = Buffer.concat([...chunks, ...central, end]);
fs.writeFileSync(outFile, zip);
const sha256 = crypto.createHash('sha256').update(zip).digest('hex');
const info = {
  generatedAt: new Date().toISOString(),
  file: path.relative(root, outFile).split(path.sep).join('/'),
  bytes: zip.length,
  sha256,
  name: manifest.name,
  version: manifest.version,
  manifestVersion: manifest.manifest_version,
  minimumChromeVersion: manifest.minimum_chrome_version,
  files: files.map((f) => f.rel),
  permissions: manifest.permissions,
  hostPermissions: manifest.host_permissions,
  optionalHostPermissions: manifest.optional_host_permissions ?? [],
  note: 'Zip contains the built production extension only. Load it by extracting it and using chrome://extensions > Load unpacked.',
};
fs.writeFileSync(path.join(root, 'docs', 'm2-package.json'), JSON.stringify(info, null, 2) + '\n');
console.log(`Packaged ${info.file}: ${info.bytes} bytes, ${files.length} files`);
console.log(`SHA-256 ${sha256}`);
