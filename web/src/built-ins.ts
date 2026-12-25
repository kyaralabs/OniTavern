import Bowser from 'bowser';
import { tagName } from './tags.ts';

export function isMobile() {
    return ['mobile', 'tablet'].includes(Bowser.parse(navigator.userAgent).platform.type ?? '');
}

export function shouldSendOnEnter(preference: unknown) {
    return preference === 1 || ((preference ?? 0) === 0 && !isMobile());
}

// Saved scripts use the original internal names, independent of where the controls live.
const builtIns = [
    'attachments',
    'caption',
    'connection-manager',
    'expressions',
    'gallery',
    'memory',
    'quick-reply',
    'regex',
    'stable-diffusion',
    'token-counter',
    'tts',
    'vectors',
];

export function builtIn(name: string) {
    return builtIns.find((item) => item === tagName(name));
}
