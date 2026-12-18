import GLib from 'gi://GLib';

const CONFIG_DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'gnome-temperatures']);
const CONFIG_PATH = GLib.build_filenamev([CONFIG_DIR, 'config.json']);

/**
 * Load the enabled sensor keys from disk, or null if no custom config exists.
 *
 * @returns {Set<string>|null}
 */
export function loadEnabledSensors() {
    try {
        const [ok, bytes] = GLib.file_get_contents(CONFIG_PATH);
        if (!ok)
            return null;
        const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        if (Array.isArray(parsed?.enabledSensors))
            return new Set(parsed.enabledSensors);
    } catch (e) {
        if (!e.matches?.(GLib.FileError, GLib.FileError.NOENT))
            console.warn('[temperatures] Failed to load config:', e);
    }
    return null;
}

/**
 * Persist the enabled sensor keys set to disk.
 *
 * @param {Set<string>|null} enabledSensors
 */
export function saveEnabledSensors(enabledSensors) {
    if (enabledSensors === null)
        return;
    try {
        GLib.mkdir_with_parents(CONFIG_DIR, 0o755);
        const payload = JSON.stringify({
            enabledSensors: [...enabledSensors],
        }, null, 2);
        GLib.file_set_contents(CONFIG_PATH, payload);
    } catch (e) {
        console.warn('[temperatures] Failed to save config:', e);
    }
}

/**
 * Check whether a sensor should be displayed given the current config.
 *
 * @param {Set<string>|null} enabledSensors
 * @param {object} sensor
 * @returns {boolean}
 */
export function isSensorEnabled(enabledSensors, sensor) {
    if (enabledSensors !== null)
        return enabledSensors.has(sensor.key);
    return Boolean(sensor.isPrimary);
}

/**
 * Build an explicit Set of enabled sensor keys from the default policy.
 *
 * @param {Array} groups
 * @returns {Set<string>}
 */
export function materializeDefaultEnabledSensors(groups) {
    const initial = new Set();
    for (const group of groups ?? []) {
        for (const device of group.devices) {
            for (const sensor of device.sensors) {
                if (isSensorEnabled(null, sensor))
                    initial.add(sensor.key);
            }
        }
    }
    return initial;
}
