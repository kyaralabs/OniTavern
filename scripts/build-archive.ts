import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { ZipArchive } from 'archiver';
import buildWeb from '../src/web-build.ts';

buildWeb();

// Only tracked runtime files. A working checkout can also contain local configuration and user data.
const paths = [
    'default',
    'public',
    'shared/engine',
    'shared/contracts/character.ts',
    'src',
    '.npmrc',
    'package.json',
    'package-lock.json',
    'server.js',
    'recover.js',
    'start.sh',
    'Start.bat',
    'LICENSE',
    'README.md',
    'Update-Instructions.txt',
    '.github/INCOMPATIBILITIES.md',
    '.github/banner.webp',
];
const files = execFileSync('git', ['ls-files', '-z', '--', ...paths], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
const zip = new ZipArchive();
const finished = pipeline(zip, fs.createWriteStream('dist/OniTavern.zip'));
zip.on('warning', (error) => zip.destroy(error));
for (const file of files) {
    zip.file(file, { name: `OniTavern/${file}`, mode: file === 'start.sh' ? 0o755 : 0o644 });
}
zip.directory('dist/web', 'OniTavern/dist/web');
await Promise.all([zip.finalize(), finished]);
