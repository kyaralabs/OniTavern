import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import process from 'node:process';

import manifest from '../package.json' with { type: 'json' };

const receipt = 'node_modules/.onitavern-install';

function fingerprint() {
    const hash = createHash('sha256')
        .update(JSON.stringify(manifest))
        .update(`${process.platform}-${process.arch}-${process.versions.modules}`);
    // A manual npm install can change native packages without touching the project's lockfile.
    for (const file of ['package-lock.json', 'node_modules/.package-lock.json']) {
        if (fs.existsSync(file)) hash.update(file).update(fs.readFileSync(file));
    }
    return hash.digest('hex');
}

if (
    !fs.existsSync(receipt) ||
    fs.readFileSync(receipt, 'utf8') !== fingerprint() ||
    Object.keys(manifest.dependencies).some((name) => !fs.existsSync(`node_modules/${name}/package.json`))
) {
    // A failed install may have changed the old tree. Retry even if the host rolls back.
    fs.rmSync(receipt, { force: true });
    console.log('Installing dependencies...');
    execSync('npm install --no-save --no-audit --no-fund --loglevel=error --no-progress --omit=dev --ignore-scripts', {
        stdio: 'inherit',
    });
    fs.writeFileSync(receipt, fingerprint());
}
