import fs from 'node:fs';
import path from 'node:path';
import yaml from 'yaml';
import color from 'chalk';
import _ from 'lodash';
import { serverDirectory } from './server-directory.ts';
import { keyToEnv, setConfigFilePath, stringToBool } from './util.ts';

type KeyMigration =
    | { oldKey: string; newKey: string; migrate?: (value: unknown) => unknown }
    | { oldKey: string; remove: true };

const keyMigrationMap: KeyMigration[] = [
    {
        oldKey: 'disableThumbnails',
        newKey: 'thumbnails.enabled',
        migrate: (value) => !value,
    },
    { oldKey: 'thumbnailsQuality', newKey: 'thumbnails.quality' },
    {
        oldKey: 'avatarThumbnailsPng',
        newKey: 'thumbnails.format',
        migrate: (value) => (value ? 'png' : 'jpg'),
    },
    {
        oldKey: 'disableChatBackup',
        newKey: 'backups.chat.enabled',
        migrate: (value) => !value,
    },
    { oldKey: 'numberOfBackups', newKey: 'backups.common.numberOfBackups' },
    { oldKey: 'maxTotalChatBackups', newKey: 'backups.chat.maxTotalBackups' },
    { oldKey: 'chatBackupThrottleInterval', newKey: 'backups.chat.throttleInterval' },
    { oldKey: 'enableExtensions', newKey: 'extensions.enabled' },
    { oldKey: 'minLogLevel', newKey: 'logging.minLogLevel' },
    {
        oldKey: 'cardsCacheCapacity',
        newKey: 'performance.memoryCacheCapacity',
        migrate: (value) => `${value}mb`,
    },
    {
        oldKey: 'cookieSecret',
        remove: true,
    },
    { oldKey: 'autorun', newKey: 'browserLaunch.enabled' },
    { oldKey: 'autorunHostname', newKey: 'browserLaunch.hostname' },
    { oldKey: 'autorunPortOverride', newKey: 'browserLaunch.port' },
    { oldKey: 'avoidLocalhost', newKey: 'browserLaunch.avoidLocalhost' },
    {
        oldKey: 'extras.promptExpansionModel',
        remove: true,
    },
    { oldKey: 'autheliaAuth', newKey: 'sso.autheliaAuth' },
    { oldKey: 'authentikAuth', newKey: 'sso.authentikAuth' },
];

/** Gets all keys from an object recursively. */
function getAllKeys(obj: unknown, prefix = ''): string[] {
    if (typeof obj !== 'object' || Array.isArray(obj) || obj === null) {
        return [];
    }

    const entries: [string, unknown][] = Object.entries(obj);
    return entries.flatMap(([key, value]) => {
        const newPrefix = prefix ? `${prefix}.${key}` : key;
        if (typeof value === 'object' && !Array.isArray(value)) {
            return getAllKeys(value, newPrefix);
        }
        return [newPrefix];
    });
}

/** Compares the current config.yaml with the default config.yaml and adds any missing values. */
export function addMissingConfigValues(configPath: string) {
    try {
        const defaultConfig: unknown = yaml.parse(
            fs.readFileSync(path.join(serverDirectory, './default/config.yaml'), 'utf8'),
        );

        if (!fs.existsSync(configPath)) {
            console.warn(
                color.yellow(
                    `Warning: config.yaml not found at ${configPath}. Creating a new one with default values.`,
                ),
            );
            fs.writeFileSync(configPath, yaml.stringify(defaultConfig));
            return;
        }

        let config: unknown = yaml.parse(fs.readFileSync(configPath, 'utf8'));

        // Migrate old keys to new keys
        const migratedKeys: { oldKey: string; newKey?: string; oldValue?: unknown; newValue: unknown }[] = [];
        for (const migration of keyMigrationMap) {
            const { oldKey } = migration;
            if ('remove' in migration) {
                if (_.has(config, oldKey)) {
                    _.unset(config, oldKey);
                    migratedKeys.push({ oldKey, newValue: undefined });
                }
                continue;
            }

            const { newKey, migrate = _.identity } = migration;
            // Migrate environment variables
            const oldEnvKey = keyToEnv(oldKey);
            const newEnvKey = keyToEnv(newKey);
            const envValue = process.env[oldEnvKey];
            if (envValue && !process.env[newEnvKey]) {
                const newValue = migrate(stringToBool(envValue));
                process.env[newEnvKey] = String(newValue);
                delete process.env[oldEnvKey];
                console.warn(
                    color.yellow(
                        `Warning: Using a deprecated environment variable: ${oldEnvKey}. Please use ${newEnvKey} instead.`,
                    ),
                );
                console.log(`Redirecting ${color.blue(oldEnvKey)}=${envValue} -> ${color.blue(newEnvKey)}=${newValue}`);
            }

            if (_.has(config, oldKey)) {
                const oldValue: unknown = _.get(config, oldKey);
                const newValue = migrate(oldValue);
                _.set(config, newKey, newValue);
                _.unset(config, oldKey);

                migratedKeys.push({
                    oldKey,
                    newKey,
                    oldValue,
                    newValue,
                });
            }
        }

        // Get all keys from the original config
        const originalKeys = getAllKeys(config);

        // Use lodash's defaultsDeep function to recursively apply default properties
        config = _.defaultsDeep(config, defaultConfig);

        // Get all keys from the updated config
        const updatedKeys = getAllKeys(config);

        // Find the keys that were added
        const addedKeys = _.difference(updatedKeys, originalKeys);

        if (addedKeys.length === 0 && migratedKeys.length === 0) {
            return;
        }

        if (addedKeys.length > 0) {
            console.log('Adding missing config values to config.yaml:', addedKeys);
        }

        if (migratedKeys.length > 0) {
            console.log('Migrating config values in config.yaml:', migratedKeys);
        }

        fs.writeFileSync(configPath, yaml.stringify(config));
    } catch (error) {
        console.warn(color.yellow('Could not add missing config values to config.yaml'), error);
    }
}

/** Performs early initialization tasks before the server starts. */
export function initConfig(configPath: string) {
    console.log('Using config path:', color.green(configPath));
    setConfigFilePath(configPath);
    addMissingConfigValues(configPath);
}

/** Removes the cache that the webpack build of `/lib.js` kept in `<dataRoot>/_webpack`. Nothing uses it any more. */
export function removeWebpackCache(dataRoot: string) {
    const cachePath = path.join(dataRoot, '_webpack');
    try {
        // lstat, so that a link is removed too, even one whose target is gone.
        if (!fs.lstatSync(cachePath, { throwIfNoEntry: false })) {
            return;
        }
        fs.rmSync(cachePath, { recursive: true, force: true });
        console.log(`Removed the old frontend library cache: ${color.green(cachePath)}`);
    } catch (error) {
        console.warn(color.yellow(`Could not remove the old frontend library cache at ${cachePath}.`), error);
    }
}
