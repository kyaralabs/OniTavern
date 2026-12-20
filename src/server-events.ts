import EventEmitter from 'node:events';
import process from 'node:process';

export const EVENT_NAMES = Object.freeze({
    /** Emitted when the server has started. */
    SERVER_STARTED: 'server-started',
});

type ServerEventMap = {
    /** The URL the server is listening on. */
    [EVENT_NAMES.SERVER_STARTED]: [event: { url: URL }];
};

/** The default event source. */
export const serverEvents = new EventEmitter<ServerEventMap>();
process.serverEvents = serverEvents;
