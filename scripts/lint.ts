import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Run both even when one reports errors. Keep them sequential because --fix can edit the same file.
for (const name of ['oxlint', 'eslint']) {
    const manifest = import.meta.resolve(`${name}/package.json`);
    const { default: pkg } = await import(manifest, { with: { type: 'json' } });
    const cli = fileURLToPath(new URL(pkg.bin[name], manifest));
    const result = spawnSync(process.execPath, [cli, '.', ...process.argv.slice(2)], { stdio: 'inherit' });
    if (result.error) console.error(result.error.message);
    if (result.status !== 0) process.exitCode = 1;
}
