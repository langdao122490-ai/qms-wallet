// Compiles M3 Solidity sources with solc-js and writes ABI + creation bytecode to packages/contracts/artifacts/m3.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'packages', 'contracts', 'src', 'm3');
const outDir = path.join(root, 'packages', 'contracts', 'artifacts', 'm3');
fs.mkdirSync(outDir, { recursive: true });

const sources = {};
for (const file of fs.readdirSync(srcDir).filter((f) => f.endsWith('.sol'))) {
  sources[`m3/${file}`] = { content: fs.readFileSync(path.join(srcDir, file), 'utf8') };
}
const input = {
  language: 'Solidity',
  sources,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: 'prague',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
  },
};
const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors ?? []).filter((e) => e.severity === 'error');
if (errors.length) {
  console.error(errors.map((e) => e.formattedMessage).join('\n'));
  process.exit(1);
}
const warnings = (output.errors ?? []).filter((e) => e.severity === 'warning');
const summary = [];
for (const [sourceName, contracts] of Object.entries(output.contracts)) {
  for (const [name, c] of Object.entries(contracts)) {
    if (!c.evm?.bytecode?.object) continue; // interfaces have no bytecode
    const artifact = {
      contractName: name,
      sourceName,
      compilerVersion: solc.version(),
      abi: c.abi,
      bytecode: '0x' + c.evm.bytecode.object,
      deployedBytecode: '0x' + c.evm.deployedBytecode.object,
    };
    fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(artifact, null, 2) + '\n');
    summary.push(`${name}: ${(artifact.bytecode.length - 2) / 2} bytes`);
  }
}
fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({ compiler: solc.version(), builtAt: new Date().toISOString(), contracts: summary, warnings: warnings.map((w) => w.formattedMessage) }, null, 2) + '\n');
console.log(summary.join('\n'));
if (warnings.length) console.log(`warnings: ${warnings.length}`);
