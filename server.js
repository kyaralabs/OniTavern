#!/usr/bin/env node
// Must stay first, so that an unsupported Node version exits before anything else loads.
import './src/node-version.js';

// Older Node versions cannot load the TypeScript modules used by the command-line parser.
const { serverDirectory } = await import('./src/server-directory.ts');
const { CommandLineParser } = await import('./src/command-line.js');

console.log(
    `Node version: ${process.version}. Running in ${process.env.NODE_ENV} environment. Server directory: ${serverDirectory}`,
);

// config.yaml will be set when parsing command line arguments
const cliArgs = new CommandLineParser().parse(process.argv);
globalThis.DATA_ROOT = cliArgs.dataRoot;
globalThis.COMMAND_LINE_ARGS = cliArgs;
process.chdir(serverDirectory);

// The server cannot work without its image library, so a machine on which it cannot run is told so now, and not
// at the first upload.
try {
    const { checkImages } = await import('./src/images.ts');
    console.log(`Image library: ${await checkImages()}.`);
} catch (error) {
    console.error(
        'The image library (sharp) does not work on this machine, and OniTavern cannot run without it.',
        'Install the dependencies again with "npm install". If that does not help, this machine is not one that sharp supports: see https://sharp.pixelplumbing.com/install.',
    );
    console.error(error);
    process.exit(1);
}

try {
    await import('./src/server-main.js');
} catch (error) {
    console.error('A critical error has occurred while starting the server:', error);
}
