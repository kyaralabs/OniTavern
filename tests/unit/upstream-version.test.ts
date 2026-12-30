import fs from 'node:fs';
import { expect, test } from 'vitest';
import manifest from '../../package.json' with { type: 'json' };

test('the documented SillyTavern release matches the package version', () => {
    const { version } = manifest;
    expect(fs.readFileSync('README.md', 'utf8')).toContain(
        `[Based on SillyTavern ${version}](https://github.com/SillyTavern/SillyTavern/releases/tag/${version})`,
    );
    for (const file of ['AGENTS.md', '.github/INCOMPATIBILITIES.md']) {
        expect(fs.readFileSync(file, 'utf8').split(/\r?\n\r?\n/)[1]).toContain(`through ${version}.`);
    }
});
