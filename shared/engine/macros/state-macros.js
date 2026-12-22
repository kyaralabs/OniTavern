import { inputs } from './runtime.js';
import { MacroRegistry, MacroCategory } from './MacroRegistry.js';

let lastGenerationTypeValue = '';
let lastGenerationTypeTrackingInitialized = false;

function ensureLastGenerationTypeTracking() {
    if (lastGenerationTypeTrackingInitialized) {
        return;
    }
    lastGenerationTypeTrackingInitialized = true;

    try {
        inputs.onGenerationStarted((type, _params, isDryRun) => {
            if (isDryRun) return;
            lastGenerationTypeValue = type || 'normal';
        });

        inputs.onChatChanged(() => {
            lastGenerationTypeValue = '';
        });
    } catch {
        // In non-runtime environments (tests), eventSource may be undefined or not fully initialized.
    }
}

/**
 * Registers macros that depend on runtime application state or event tracking
 * rather than static environment fields.
 */
export function registerStateMacros() {
    const register = MacroRegistry.registerFrom('state-macros.js');
    ensureLastGenerationTypeTracking();

    register('lastGenerationType', {
        category: MacroCategory.STATE,
        description:
            'Type of the last queued generation request (e.g. "normal", "impersonate", "regenerate", "quiet", "swipe", "continue"). Empty if none yet or chat was switched.',
        returns: 'Type of the last queued generation request.',
        handler: () => lastGenerationTypeValue,
    });

    // Macro that checks if an extension is enabled
    register('hasExtension', {
        category: MacroCategory.STATE,
        unnamedArgs: [
            {
                name: 'extensionName',
                type: 'string',
                description: 'The name of the extension to check',
            },
        ],
        description: 'Checks if a specific extension is enabled. If the extension does not exist, returns false.',
        returns: 'true if the extension is enabled, false otherwise.',
        handler: ({ unnamedArgs: [extensionName] }) => {
            return String(inputs.hasExtension(extensionName));
        },
    });
}
