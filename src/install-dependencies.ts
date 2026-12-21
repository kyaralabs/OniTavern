import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import process from 'node:process';

import manifest from '../package.json' with { type: 'json' };

// Keep the receipt with the packages. Switching branches or copying native packages
// from another platform must invalidate it even if file timestamps stayed the same.
const receipt = 'node_modules/.onitavern-install';
const fingerprint = createHash('sha256')
    .update(JSON.stringify(manifest))
    .update(fs.readFileSync('package-lock.json'))
    .update(`${process.platform}-${process.arch}-${process.versions.modules}`)
    .digest('hex');

if (
    !fs.existsSync(receipt) ||
    fs.readFileSync(receipt, 'utf8') !== fingerprint ||
    Object.keys(manifest.dependencies).some((name) => !fs.existsSync(`node_modules/${name}/package.json`))
) {
    // A failed install may have changed the old tree. Retry even if the host rolls back.
    fs.rmSync(receipt, { force: true });
    console.log('Installing dependencies...');
    execSync('npm install --no-save --no-audit --no-fund --loglevel=error --no-progress --omit=dev --ignore-scripts', {
        stdio: 'inherit',
    });
    fs.writeFileSync(receipt, fingerprint);
}
