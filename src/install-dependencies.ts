import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import process from 'node:process';

import manifest from '../package.json' with { type: 'json' };
import buildWeb, { needsWebBuild } from './web-build.ts';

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

function install(buildTools: boolean) {
    if (fs.existsSync(receipt)) {
        const installed = fs.readFileSync(receipt, 'utf8');
        const key = fingerprint();
        const required = buildTools ? { ...manifest.dependencies, ...manifest.devDependencies } : manifest.dependencies;
        if (
            (installed === `dev:${key}` || (!buildTools && installed === `prod:${key}`)) &&
            Object.keys(required).every((name) => fs.existsSync(`node_modules/${name}/package.json`))
        ) {
            return;
        }
    }

    // A failed install may have changed the old tree. Retry even if the host rolls back.
    fs.rmSync(receipt, { force: true });
    console.log('Installing dependencies...');
    const mode = buildTools ? '--include=dev' : '--omit=dev';
    // Both esbuild and Vite need platform binaries that npm classifies as optional.
    execSync(
        `npm install --no-save --no-audit --no-fund --loglevel=error --no-progress ${mode} --include=optional --ignore-scripts`,
        {
            stdio: 'inherit',
        },
    );
    fs.writeFileSync(receipt, `${buildTools ? 'dev' : 'prod'}:${fingerprint()}`);
}

function prepare() {
    try {
        if (needsWebBuild()) {
            install(true);
            buildWeb();
            return;
        }
    } catch (error) {
        console.error(error);
        console.warn(
            'Could not build the web interface. Keeping the last build if available. Retrying on next launch.',
        );
    }
    install(false);
}

prepare();
