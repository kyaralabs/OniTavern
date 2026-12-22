import fs from 'node:fs';
import { build } from 'esbuild';
import { expect, test } from 'vitest';

// The current page loads these modules without a bundler. Inject page state and
// libraries at the call site, even when the dependency is several imports away.
test('shared modules import only other shared modules', async () => {
    const entryPoints = fs.globSync('shared/engine/**/*.js').map((file) => file.replaceAll('\\', '/'));
    const { metafile } = await build({
        entryPoints,
        bundle: true,
        format: 'esm',
        outdir: 'out',
        write: false,
        metafile: true,
        logOverride: { 'unsupported-dynamic-import': 'error' },
    });
    expect(Object.keys(metafile.inputs).sort()).toEqual(entryPoints.sort());
});
