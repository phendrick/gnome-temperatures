import GLib from 'gi://GLib';
import {formatTemperature, readAllSensorsAsync} from './sensors.js';

const loop = new GLib.MainLoop(null, false);

(async () => {
    try {
        const startUs = GLib.get_monotonic_time();
        const result = await readAllSensorsAsync();
        const elapsedMs = ((GLib.get_monotonic_time() - startUs) / 1000).toFixed(2);

        print(`Read completed in ${elapsedMs} ms at ${result.timestamp.format('%H:%M:%S')}`);
        print(`Summary: CPU=${result.summary.cpu !== null ? formatTemperature(result.summary.cpu) : 'n/a'}, GPU=${result.summary.gpu !== null ? formatTemperature(result.summary.gpu) : 'n/a'}`);
        print('');

        for (const group of result.groups) {
            print(`[${group.title}]`);
            for (const device of group.devices) {
                const header = device.deviceName
                    ? `${device.deviceName} (${device.driverName})`
                    : device.driverName;
                print(`  ${header}:`);
                for (const s of device.sensors) {
                    const thresh = [];
                    if (s.max !== null)
                        thresh.push(`max=${s.max.toFixed(0)}°C`);
                    if (s.crit !== null)
                        thresh.push(`crit=${s.crit.toFixed(0)}°C`);
                    const extra = thresh.length ? ` (${thresh.join(', ')})` : '';
                    print(`    - ${s.label}: ${formatTemperature(s.temp)} [${s.severity}]${extra}`);
                }
            }
        }
    } catch (e) {
        printerr(`Error: ${e.message}\n${e.stack}`);
        imports.system.exit(1);
    } finally {
        loop.quit();
    }
})();

loop.run();
