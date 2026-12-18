import Adw from 'gi://Adw';
import Gio from 'gi://Gio';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    isSensorEnabled,
    loadEnabledSensors,
    materializeDefaultEnabledSensors,
    saveEnabledSensors,
} from './config.js';
import {formatTemperature, readAllSensorsAsync} from './sensors.js';

export default class TemperaturesPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(520, 620);

        const page = new Adw.PreferencesPage({
            title: _('Sensors'),
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        const statusGroup = new Adw.PreferencesGroup();
        const statusRow = new Adw.ActionRow({
            title: _('Reading sensors…'),
        });
        statusGroup.add(statusRow);
        page.add(statusGroup);

        const cancellable = new Gio.Cancellable();
        window.connect('close-request', () => {
            cancellable.cancel();
            return false;
        });

        let enabledSensors = loadEnabledSensors();

        readAllSensorsAsync(cancellable).then(result => {
            if (cancellable.is_cancelled())
                return;

            page.remove(statusGroup);

            if (result.groups.length === 0) {
                const emptyGroup = new Adw.PreferencesGroup();
                emptyGroup.add(new Adw.ActionRow({
                    title: _('No temperature sensors found.'),
                }));
                page.add(emptyGroup);
                return;
            }

            for (const group of result.groups) {
                for (let i = 0; i < group.devices.length; i++) {
                    const device = group.devices[i];
                    const title = i === 0 ? group.title : '';
                    const description = device.deviceName &&
                        (device.sensors.length > 1 || device.deviceName !== device.sensors[0].label)
                        ? device.deviceName
                        : '';

                    const prefGroup = new Adw.PreferencesGroup({
                        title,
                        description,
                    });

                    for (const sensor of device.sensors) {
                        const row = new Adw.SwitchRow({
                            title: sensor.label,
                            subtitle: formatTemperature(sensor.temp),
                            active: isSensorEnabled(enabledSensors, sensor),
                        });

                        row.connect('notify::active', () => {
                            if (enabledSensors === null)
                                enabledSensors = materializeDefaultEnabledSensors(result.groups);

                            if (row.active)
                                enabledSensors.add(sensor.key);
                            else
                                enabledSensors.delete(sensor.key);

                            saveEnabledSensors(enabledSensors);
                        });

                        prefGroup.add(row);
                    }

                    page.add(prefGroup);
                }
            }
        }).catch(e => {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            console.error('[temperatures] Failed to read sensors in preferences:', e);
            statusRow.title = _('Could not read temperature sensors.');
        });
    }
}
