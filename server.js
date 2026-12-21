#!/usr/bin/env node
import './src/check-node.js';

// Older Node versions must see the version check before loading TypeScript.
await import('./src/launch.ts');
