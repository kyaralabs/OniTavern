#!/usr/bin/env node
import './src/check-node.js';
import Module from 'node:module';

// Check the runtime and enable the compile cache before loading the TypeScript modules.
Module.enableCompileCache();
await import('./src/launch.ts');
