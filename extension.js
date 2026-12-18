import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {isSensorEnabled, loadEnabledSensors} from './config.js';
import {formatTemperature, readAllSensorsAsync} from './sensors.js';

const ICON_RELATIVE_PATH = 'icons/hicolor/scalable/status/temperature-symbolic.svg';
const POLL_INTERVAL_SECONDS = 2;

const SettingsMenuItem = GObject.registerClass({
    Signals: {
        'settings-requested': {},
    },
}, class SettingsMenuItem extends PopupMenu.PopupImageMenuItem {
    _init() {
        super._init(_('Settings'), 'emblem-system-symbolic');
    }

    activate(_event) {
        this.emit('settings-requested');
    }
});

const TemperaturesToggle = GObject.registerClass(
class TemperaturesToggle extends QuickMenuToggle {
    _init(extensionPath, openPreferences) {
        super._init({
            title: _('Temperatures'),
            toggleMode: false,
            menuButtonAccessibleName: _('Open temperature sensors menu'),
        });

        this._destroyed = false;
        this._cancellable = null;
        this._pollSourceId = 0;
        this._hasRenderedOnce = false;
        this._openPreferences = openPreferences;
        this._enabledSensors = loadEnabledSensors();
        this._menuOpenId = 0;
        this._qsMenu = null;
        this._qsMenuOpenId = 0;

        this._icon = Gio.icon_new_for_string(`${extensionPath}/${ICON_RELATIVE_PATH}`);
        this.gicon = this._icon;

        this.menu.setHeader(this._icon, _('Temperatures'), null);

        this._sensorsSection = new PopupMenu.PopupMenuSection();
        this._scrollView = new St.ScrollView({
            style_class: 'temperatures-scroll-view',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
        });
        this._listBox = new St.BoxLayout({
            style_class: 'temperatures-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scrollView.add_child(this._listBox);
        this._sensorsSection.box.add_child(this._scrollView);
        this.menu.addMenuItem(this._sensorsSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._settingsItem = new SettingsMenuItem();
        this._settingsItem.connectObject('settings-requested', () => {
            this._qsMenu?.close();
            this._openPreferences?.();
        }, this);
        this.menu.addMenuItem(this._settingsItem);

        // Clicking either the tile body or the expand chevron toggles the sensor menu.
        this.connectObject('clicked', () => {
            this.menu.toggle();
        }, this);

        // Fetch sensor readings strictly on demand when the submenu expands, poll every
        // 2 seconds while open, and clear captured values when it closes.
        this._menuOpenId = this.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._updateScrollMaxHeight();
                this._refresh();
                this._startPolling();
            } else {
                this._clearCapturedState();
            }
        });

        // Also clear captured values when the outer Quick Settings panel closes.
        this._qsMenu = Main.panel.statusArea.quickSettings?.menu ?? null;
        if (this._qsMenu) {
            this._qsMenuOpenId = this._qsMenu.connect('open-state-changed', (_menu, isOpen) => {
                if (!isOpen)
                    this._clearCapturedState();
            });
        }
    }

    _updateScrollMaxHeight() {
        const monitor = Main.layoutManager.findMonitorForActor(this) ?? Main.layoutManager.primaryMonitor;
        const workArea = monitor ? Main.layoutManager.getWorkAreaForMonitor(monitor.index) : null;
        if (!workArea)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        let maxStageHeight = Math.min(280 * scaleFactor, Math.floor(workArea.height * 0.28));

        if (this.mapped) {
            const [, toggleY] = this.get_transformed_position();
            const [, toggleHeight] = this.get_transformed_size();
            const remainingBelow = (workArea.y + workArea.height) - (toggleY + toggleHeight);
            if (remainingBelow > 0) {
                const chromeHeight = 145 * scaleFactor;
                maxStageHeight = Math.min(maxStageHeight, Math.floor(remainingBelow - chromeHeight));
            }
        }

        const maxCssHeight = Math.max(100, Math.floor(maxStageHeight / scaleFactor));
        this._scrollView.style = `max-height: ${maxCssHeight}px;`;
    }

    _clearCapturedState() {
        this._stopPolling();
        this._cancelRefresh();
        this._hasRenderedOnce = false;
        this._listBox.destroy_all_children();
        this.menu.setHeader(this._icon, _('Temperatures'), null);
    }

    _startPolling() {
        this._stopPolling();
        this._pollSourceId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            POLL_INTERVAL_SECONDS,
            () => {
                if (this._destroyed || !this.menu.isOpen) {
                    this._pollSourceId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                if (!this._cancellable)
                    this._refresh({quiet: true});
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    _stopPolling() {
        if (this._pollSourceId) {
            GLib.Source.remove(this._pollSourceId);
            this._pollSourceId = 0;
        }
    }

    _cancelRefresh() {
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
    }

    async _refresh({quiet = false} = {}) {
        if (this._destroyed)
            return;

        this._cancelRefresh();
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        if (!quiet)
            this.menu.setHeader(this._icon, _('Temperatures'), _('Reading sensors…'));
        if (!this._hasRenderedOnce)
            this._renderStatusMessage(_('Reading sensors…'));

        try {
            const result = await readAllSensorsAsync(cancellable);
            if (this._destroyed || cancellable.is_cancelled())
                return;

            this._hasRenderedOnce = true;
            this._enabledSensors = loadEnabledSensors();
            this._renderSensors(result);
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) || this._destroyed)
                return;

            console.error('[temperatures] Failed to read sensors:', e);
            this.menu.setHeader(this._icon, _('Temperatures'), _('Read failed'));
            this._renderStatusMessage(_('Could not read temperature sensors.'));
        } finally {
            if (this._cancellable === cancellable)
                this._cancellable = null;
        }
    }

    _renderStatusMessage(text) {
        this._listBox.destroy_all_children();
        const label = new St.Label({
            style_class: 'temperatures-empty-label',
            text,
            opacity: 165,
            x_expand: true,
        });
        this._listBox.add_child(label);
    }

    _filterGroups(groups) {
        const filteredGroups = [];
        for (const group of groups) {
            const filteredDevices = [];
            for (const device of group.devices) {
                const sensors = device.sensors.filter(
                    sensor => isSensorEnabled(this._enabledSensors, sensor)
                );
                if (sensors.length > 0)
                    filteredDevices.push({...device, sensors});
            }
            if (filteredDevices.length > 0)
                filteredGroups.push({...group, devices: filteredDevices});
        }
        return filteredGroups;
    }

    _renderSensors(result) {
        this._listBox.destroy_all_children();

        this.menu.setHeader(this._icon, _('Temperatures'), null);

        const filteredGroups = this._filterGroups(result.groups);

        if (result.groups.length === 0) {
            this._renderStatusMessage(_('No temperature sensors found.'));
            return;
        }

        if (filteredGroups.length === 0) {
            this._renderStatusMessage(_('No sensors selected. Open Settings to enable sensors.'));
            return;
        }

        this._renderGroupedList(filteredGroups, sensor => this._createSensorRow(sensor));
    }

    _renderGroupedList(groups, createRowFn) {
        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            const sectionBox = new St.BoxLayout({
                style_class: i === 0
                    ? 'temperatures-group temperatures-group-first'
                    : 'temperatures-group',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
            });

            const singleNamedDevice = group.devices.length === 1 && group.devices[0].deviceName;
            const showInlineDeviceName = singleNamedDevice &&
                (group.devices[0].sensors.length > 1 ||
                    group.devices[0].deviceName !== group.devices[0].sensors[0].label);

            const headerBox = new St.BoxLayout({
                style_class: 'temperatures-group-header',
                x_expand: true,
            });
            headerBox.add_child(new St.Label({
                style_class: 'temperatures-group-title',
                text: group.title,
                opacity: 190,
                y_align: Clutter.ActorAlign.CENTER,
            }));

            if (showInlineDeviceName) {
                const deviceLabel = new St.Label({
                    style_class: 'temperatures-group-device',
                    text: group.devices[0].deviceName,
                    opacity: 140,
                    x_expand: true,
                    x_align: Clutter.ActorAlign.END,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                deviceLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                headerBox.add_child(deviceLabel);
            }
            sectionBox.add_child(headerBox);

            for (const device of group.devices) {
                const showDeviceSubheader = group.devices.length > 1 &&
                    device.deviceName &&
                    (device.sensors.length > 1 || device.deviceName !== device.sensors[0].label);

                if (showDeviceSubheader) {
                    const subheader = new St.Label({
                        style_class: 'temperatures-device-subheader',
                        text: device.deviceName,
                        opacity: 165,
                        x_expand: true,
                    });
                    subheader.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                    sectionBox.add_child(subheader);
                }

                for (const sensor of device.sensors)
                    sectionBox.add_child(createRowFn(sensor, group));
            }

            this._listBox.add_child(sectionBox);
        }
    }

    _createSensorRow(sensor) {
        const row = new St.BoxLayout({
            style_class: 'temperatures-sensor-row',
            x_expand: true,
        });

        const nameLabel = new St.Label({
            style_class: 'temperatures-sensor-label',
            text: sensor.label,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        const valueLabel = new St.Label({
            style_class: `temperatures-sensor-value temperatures-severity-${sensor.severity}`,
            text: formatTemperature(sensor.temp),
            y_align: Clutter.ActorAlign.CENTER,
        });

        row.add_child(nameLabel);
        row.add_child(valueLabel);
        return row;
    }

    destroy() {
        this._destroyed = true;
        this._stopPolling();
        this._cancelRefresh();

        if (this._qsMenu && this._qsMenuOpenId) {
            this._qsMenu.disconnect(this._qsMenuOpenId);
            this._qsMenuOpenId = 0;
        }
        this._qsMenu = null;

        if (this.menu && this._menuOpenId) {
            this.menu.disconnect(this._menuOpenId);
            this._menuOpenId = 0;
        }

        this._settingsItem?.disconnectObject(this);
        this._icon = null;
        super.destroy();
    }
});

const TemperaturesIndicator = GObject.registerClass(
class TemperaturesIndicator extends SystemIndicator {
    _init(extensionPath, openPreferences) {
        super._init();

        // Keep a hidden top-bar indicator slot so the extension lives solely as a
        // Quick Settings tile without adding top-panel clutter.
        this._indicator = this._addIndicator();
        this._indicator.visible = false;

        this._toggle = new TemperaturesToggle(extensionPath, openPreferences);
        this.quickSettingsItems.push(this._toggle);
    }

    destroy() {
        this.quickSettingsItems.forEach(item => item.destroy());
        super.destroy();
    }
});

export default class TemperaturesExtension extends Extension {
    enable() {
        this._indicator = new TemperaturesIndicator(this.path, () => this.openPreferences());
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
