import type { CommandLineArguments } from './src/command-line.ts';
import type { serverEvents } from './src/server-events.ts';

declare global {
    namespace NodeJS {
        export interface Process {
            /**
             * A global instance of the server events emitter.
             */
            serverEvents: typeof serverEvents;
        }
    }

    /**
     * The root directory for user data.
     */
    var DATA_ROOT: string;

    /**
     * Parsed command line arguments.
     */
    var COMMAND_LINE_ARGS: CommandLineArguments;
}
