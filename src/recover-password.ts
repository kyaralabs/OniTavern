import storage from 'node-persist';
import { getConfig } from './util.js';
import { type User, initUserStorage, getPasswordSalt, getPasswordHash, toKey } from './users.js';

/**
 * Recovers a user account by enabling it and optionally setting a new password.
 * @param userPassword The new password for the account. If not provided, sets an empty password.
 */
export async function recoverPassword(userAccount: string, userPassword?: string) {
    const config: { dataRoot?: string } = getConfig();
    if (!config.dataRoot) {
        console.error('No "dataRoot" setting found in config.yaml file.');
        process.exit(1);
    }
    await initUserStorage(config.dataRoot);

    const user: User | undefined = await storage.get(toKey(userAccount));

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
