import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const output = 'dist/web';
const inputs = [
    'web/**/*',
    'web/.env*',
    'shared/**/*',
    'public/scripts/util/ThemeGenerator.js',
    'src/web-build.ts',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
];

function fingerprint(patterns: string[], cwd = '.') {
    const hash = createHash('sha256');
    for (const file of fs.globSync(patterns, { cwd, exclude: ['**/node_modules/**'] }).sort()) {
        const name = path.join(cwd, file);
        if (!fs.statSync(name).isFile()) continue;
        const contents = fs.readFileSync(name);
        hash.update(file).update(`\0${contents.length}\0`).update(contents);
    }
    return hash.digest('hex');
}

export function needsWebBuild() {
    // Release ZIPs carry the finished build without the sources.
    if (!fs.existsSync('web')) return false;
    const receipt = path.join(output, '.build');
    return (
        !fs.existsSync(receipt) ||
        fs.readFileSync(receipt, 'utf8') !== fingerprint(inputs) + fingerprint(['**/*'], output)
    );
}

export default function buildWeb() {
    console.log('Building the interface for /next...');
    const source = fingerprint(inputs);
    fs.mkdirSync('dist', { recursive: true });
    const staging = fs.mkdtempSync('dist/.web-');
    const next = path.resolve(staging, 'new');
    const previous = staging + '-old';
    try {
        execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', 'web', '--outDir', next], {
            stdio: 'inherit',
        });
        fs.accessSync(path.join(next, 'index.html'));
        fs.writeFileSync(path.join(next, '.build'), source + fingerprint(['**/*'], next));

        // Windows cannot replace a populated directory with a single rename.
        if (fs.existsSync(output)) fs.renameSync(output, previous);
        try {
            fs.renameSync(next, output);
        } catch (error) {
            if (fs.existsSync(previous)) fs.renameSync(previous, output);
            throw error;
        }
        fs.rmSync(previous, { recursive: true, force: true });
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }
}

if (import.meta.main) buildWeb();
