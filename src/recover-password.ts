import process from 'node:process';
import storage from 'node-persist';
import { getConfig, setConfigFilePath } from './util.ts';

const userAccount = process.argv[2];
const userPassword = process.argv[3];

if (!userAccount) {
    console.error('A tool for recovering lost SillyTavern accounts. Uses a "dataRoot" setting from config.yaml file.');
    console.error('Usage: node recover.js [account] (password)');
    console.error('Example: node recover.js admin password');
    process.exit(1);
}

// The user storage module reads configuration when it loads.
setConfigFilePath('./config.yaml');
const { getUserAccount, initUserStorage, getPasswordSalt, getPasswordHash, toKey } = await import('./users.ts');
await recoverPassword(userAccount, userPassword);

/**
 * Recovers a user account by enabling it and optionally setting a new password.
 * @param userPassword The new password for the account. If not provided, sets an empty password.
 */
async function recoverPassword(userAccount: string, userPassword?: string) {
    const config = getConfig();
    if (!config.dataRoot) {
        console.error('No "dataRoot" setting found in config.yaml file.');
        process.exit(1);
    }
    await initUserStorage(config.dataRoot);

    const user = await getUserAccount(userAccount);

    if (!user) {
        console.error(`User "${userAccount}" not found.`);
        process.exit(1);
    }

    if (!user.enabled) {
        console.log('User is disabled. Enabling...');
        user.enabled = true;
    }

    if (userPassword) {
        console.log('Setting new password...');
        const salt = getPasswordSalt();
        const passwordHash = getPasswordHash(userPassword, salt);
        user.password = passwordHash;
        user.salt = salt;
    } else {
        console.log('Setting an empty password...');
        user.password = '';
        user.salt = '';
    }

    await storage.setItem(toKey(userAccount), user);
    console.log('User recovered. A program will exit now.');
}
