import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async', 'close_finish');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');

const HWMON_DIR = '/sys/class/hwmon';
const THERMAL_DIR = '/sys/class/thermal';
const PCI_IDS_PATHS = [
    '/usr/share/hwdata/pci.ids',
    '/usr/share/misc/pci.ids',
    '/usr/share/pci.ids',
];

const CPU_DRIVERS = new Set([
    'k10temp',
    'zenpower',
    'coretemp',
    'cpu_thermal',
    'x86_pkg_temp',
    'fam15h_power',
    'cputemp',
    'k8temp',
    'via_cputemp',
]);

const GPU_DRIVERS = new Set([
    'amdgpu',
    'radeon',
    'nouveau',
    'i915',
    'xe',
    'nvidia',
    'panfrost',
    'v3d',
]);

const STORAGE_DRIVERS = new Set([
    'nvme',
    'drivetemp',
]);

const MEMORY_DRIVERS = new Set([
    'spd5118',
    'jc42',
]);

const MOTHERBOARD_DRIVERS = new Set([
    'asusec',
    'asus',
    'asus_ec_sensors',
    'gigabyte_wmi',
    'msi_ec',
    'nct6775',
    'nct6776',
    'nct6779',
    'nct6791',
    'nct6792',
    'nct6793',
    'nct6795',
    'nct6796',
    'nct6797',
    'nct6798',
    'nct6799',
    'it87',
    'it8688',
    'it8689',
    'it8728',
    'f71882fg',
    'lm75',
    'lm78',
    'lm85',
    'w83627ehf',
    'dell_smm',
    'thinkpad',
    'hp_wmi',
    'acpitz',
    'pch_cannonlake',
    'pch_cometlake',
    'pch_skylake',
    'pch_wildcat_point',
    'corsaircpro',
    'corsairpsu',
    'kraken2',
    'kraken3',
    'aquacomputer_d5next',
]);

const CATEGORY_META = {
    cpu: {title: 'CPU', order: 0, warm: 75, hot: 90},
    gpu: {title: 'GPU', order: 1, warm: 75, hot: 90},
    storage: {title: 'Storage', order: 2, warm: 60, hot: 75},
    memory: {title: 'Memory', order: 3, warm: 55, hot: 70},
    motherboard: {title: 'Motherboard', order: 4, warm: 70, hot: 85},
    other: {title: 'Other', order: 5, warm: 70, hot: 85},
};

const PRIMARY_SENSOR_PATTERNS = {
    cpu: /tctl|tdie|package/i,
    gpu: /edge|core|junction/i,
};

/**
 * Pick the primary sensor from a category group (first device, matching label or first sensor).
 *
 * @param {object|undefined} group
 * @returns {object|null}
 */
export function findPrimarySensor(group) {
    if (!group?.devices?.length)
        return null;
    const sensors = group.devices[0].sensors;
    if (!sensors?.length)
        return null;
    const pattern = PRIMARY_SENSOR_PATTERNS[group.id];
    if (pattern)
        return sensors.find(s => pattern.test(s.label)) ?? sensors[0];
    return sensors[0];
}

const GPU_LABEL_MAP = {
    edge: 'Edge',
    junction: 'Junction',
    mem: 'Memory',
    hotspot: 'Hotspot',
};

const decoder = new TextDecoder('utf-8');

let cachedCpuModel = undefined;
let cachedPciIdsText = undefined;
const pciNameCache = new Map();

async function readTextFile(path, cancellable = null) {
    try {
        const file = Gio.File.new_for_path(path);
        const [bytes] = await file.load_contents_async(cancellable);
        return decoder.decode(bytes).trim();
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw e;
        return null;
    }
}

async function listDirectoryNames(path, cancellable = null) {
    const file = Gio.File.new_for_path(path);
    let enumerator;
    try {
        enumerator = await file.enumerate_children_async(
            'standard::name',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw e;
        return [];
    }

    const names = [];
    try {
        while (true) {
            const infos = await enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable);
            if (!infos || infos.length === 0)
                break;
            for (const info of infos)
                names.push(info.get_name());
        }
    } finally {
        try {
            await enumerator.close_async(GLib.PRIORITY_DEFAULT, null);
        } catch {
            // Ignore close errors on already-cancelled enumerators.
        }
    }
    return names;
}

function parseMillidegrees(raw) {
    if (raw === null || raw === '')
        return null;
    const num = Number.parseInt(raw, 10);
    if (!Number.isFinite(num))
        return null;
    return num / 1000.0;
}

function isValidTemp(celsius) {
    return celsius !== null && Number.isFinite(celsius) && celsius > -50 && celsius < 200;
}

function isValidThreshold(celsius) {
    return celsius !== null && Number.isFinite(celsius) && celsius >= 20 && celsius <= 150;
}

async function getCpuModelName(cancellable) {
    if (cachedCpuModel !== undefined)
        return cachedCpuModel;

    const text = await readTextFile('/proc/cpuinfo', cancellable);
    if (!text) {
        cachedCpuModel = null;
        return null;
    }

    const match = text.match(/^model name\s*:\s*(.+)$/m);
    if (!match) {
        cachedCpuModel = null;
        return null;
    }

    cachedCpuModel = match[1]
        .replace(/\s+\d+-Core Processor$/i, '')
        .replace(/\s+w\/\s+Radeon.*$/i, '')
        .replace(/\s+CPU\s+@.*$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    return cachedCpuModel;
}

async function getPciIdsText(cancellable) {
    if (cachedPciIdsText !== undefined)
        return cachedPciIdsText;

    for (const path of PCI_IDS_PATHS) {
        const text = await readTextFile(path, cancellable);
        if (text) {
            cachedPciIdsText = text;
            return text;
        }
    }
    cachedPciIdsText = null;
    return null;
}

function cleanPciDeviceName(rawName) {
    const bracketMatch = rawName.match(/\[([^\]]+)\]/);
    if (bracketMatch)
        return bracketMatch[1].trim();
    return rawName.trim();
}

async function lookupPciDeviceName(vendorHex, deviceHex, cancellable) {
    if (!vendorHex || !deviceHex)
        return null;

    const vendor = vendorHex.replace(/^0x/i, '').toLowerCase().padStart(4, '0');
    const device = deviceHex.replace(/^0x/i, '').toLowerCase().padStart(4, '0');
    const key = `${vendor}:${device}`;
    if (pciNameCache.has(key))
        return pciNameCache.get(key);

    const text = await getPciIdsText(cancellable);
    if (!text) {
        pciNameCache.set(key, null);
        return null;
    }

    const vendorPrefix = `${vendor}  `;
    const devicePrefix = `\t${device}  `;
    let inVendor = false;
    let found = null;

    for (const line of text.split('\n')) {
        if (line.length === 0 || line[0] === '#')
            continue;
        if (line[0] !== '\t') {
            if (inVendor)
                break;
            if (line.startsWith(vendorPrefix))
                inVendor = true;
            continue;
        }
        if (inVendor && line.startsWith(devicePrefix)) {
            found = cleanPciDeviceName(line.slice(devicePrefix.length));
            break;
        }
    }

    pciNameCache.set(key, found);
    return found;
}

function classifyDriver(driverName) {
    const lower = driverName.toLowerCase();
    if (CPU_DRIVERS.has(lower))
        return 'cpu';
    if (GPU_DRIVERS.has(lower))
        return 'gpu';
    if (STORAGE_DRIVERS.has(lower))
        return 'storage';
    if (MEMORY_DRIVERS.has(lower))
        return 'memory';
    if (MOTHERBOARD_DRIVERS.has(lower) || lower.startsWith('nct67') || lower.startsWith('it8'))
        return 'motherboard';
    return 'other';
}

function isWifiDriver(driverName) {
    const lower = driverName.toLowerCase();
    return lower.includes('iwlwifi') ||
        lower.includes('phy0') ||
        lower.includes('phy1') ||
        lower.startsWith('mt79') ||
        lower.startsWith('mt76') ||
        lower.startsWith('ath1') ||
        lower.startsWith('rtw8');
}

function formatSensorLabel(category, driverName, rawLabel, index) {
    if (category === 'gpu') {
        const key = (rawLabel || '').toLowerCase();
        if (GPU_LABEL_MAP[key])
            return GPU_LABEL_MAP[key];
    }

    if (rawLabel)
        return rawLabel;

    if (isWifiDriver(driverName))
        return 'Wi-Fi';

    return `Sensor ${index}`;
}

function computeSeverity(category, temp, max, crit) {
    const defaults = CATEGORY_META[category] ?? CATEGORY_META.other;
    const hotThreshold = isValidThreshold(crit)
        ? Math.min(crit - 5, Math.max(defaults.hot, crit - 10))
        : defaults.hot;
    const warmThreshold = isValidThreshold(max) && max < hotThreshold
        ? Math.min(defaults.warm, max)
        : Math.min(defaults.warm, hotThreshold - 15);

    if (temp >= hotThreshold)
        return 'hot';
    if (temp >= warmThreshold)
        return 'warm';
    return 'normal';
}

async function readHwmonDevice(hwmonName, cancellable) {
    const dirPath = `${HWMON_DIR}/${hwmonName}`;
    const [driverName, entries] = await Promise.all([
        readTextFile(`${dirPath}/name`, cancellable),
        listDirectoryNames(dirPath, cancellable),
    ]);

    if (!driverName)
        return null;

    const tempIndices = entries
        .map(name => {
            const m = name.match(/^temp(\d+)_input$/);
            return m ? Number.parseInt(m[1], 10) : null;
        })
        .filter(n => n !== null)
        .sort((a, b) => a - b);

    if (tempIndices.length === 0)
        return null;

    const category = classifyDriver(driverName);

    const [model, vendor, device, bootVga, ...readings] = await Promise.all([
        category === 'storage' ? readTextFile(`${dirPath}/device/model`, cancellable) : Promise.resolve(null),
        category === 'gpu' ? readTextFile(`${dirPath}/device/vendor`, cancellable) : Promise.resolve(null),
        category === 'gpu' ? readTextFile(`${dirPath}/device/device`, cancellable) : Promise.resolve(null),
        category === 'gpu' ? readTextFile(`${dirPath}/device/boot_vga`, cancellable) : Promise.resolve(null),
        ...tempIndices.map(async idx => {
            const [rawTemp, rawLabel, rawMax, rawCrit] = await Promise.all([
                readTextFile(`${dirPath}/temp${idx}_input`, cancellable),
                readTextFile(`${dirPath}/temp${idx}_label`, cancellable),
                readTextFile(`${dirPath}/temp${idx}_max`, cancellable),
                readTextFile(`${dirPath}/temp${idx}_crit`, cancellable),
            ]);

            const temp = parseMillidegrees(rawTemp);
            if (!isValidTemp(temp))
                return null;

            const max = parseMillidegrees(rawMax);
            const crit = parseMillidegrees(rawCrit);

            return {
                index: idx,
                label: formatSensorLabel(category, driverName, rawLabel, idx),
                rawLabel,
                temp,
                max: isValidThreshold(max) ? max : null,
                crit: isValidThreshold(crit) ? crit : null,
                severity: computeSeverity(category, temp, max, crit),
            };
        }),
    ]);

    const sensors = readings.filter(r => r !== null);
    if (sensors.length === 0)
        return null;

    let deviceName = null;
    if (category === 'cpu') {
        deviceName = await getCpuModelName(cancellable);
    } else if (category === 'gpu') {
        deviceName = await lookupPciDeviceName(vendor, device, cancellable);
        if (!deviceName)
            deviceName = bootVga === '1' ? 'Discrete GPU' : driverName.toUpperCase();
    } else if (category === 'storage' && model) {
        deviceName = model.replace(/\s+/g, ' ').trim();
    } else if (isWifiDriver(driverName)) {
        deviceName = 'Wi-Fi';
    }

    return {
        hwmonName,
        driverName,
        category,
        deviceName,
        bootVga: bootVga === '1',
        sensors,
    };
}

async function readNvidiaSmi(cancellable) {
    if (!GLib.file_test('/proc/driver/nvidia/version', GLib.FileTest.EXISTS))
        return [];

    const nvidiaSmiPath = GLib.find_program_in_path('nvidia-smi');
    if (!nvidiaSmiPath)
        return [];

    try {
        const proc = Gio.Subprocess.new(
            [
                nvidiaSmiPath,
                '--query-gpu=name,temperature.gpu',
                '--format=csv,noheader,nounits',
            ],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
        );
        const [stdout] = await proc.communicate_utf8_async(null, cancellable);
        if (!proc.get_successful() || !stdout)
            return [];

        const devices = [];
        for (const line of stdout.trim().split('\n')) {
            const parts = line.split(',').map(s => s.trim());
            if (parts.length < 2)
                continue;
            const temp = Number.parseFloat(parts[1]);
            if (!isValidTemp(temp))
                continue;
            devices.push({
                hwmonName: `nvidia-smi-${devices.length}`,
                driverName: 'nvidia',
                category: 'gpu',
                deviceName: parts[0],
                bootVga: true,
                sensors: [{
                    index: 1,
                    label: 'GPU Core',
                    rawLabel: 'GPU Core',
                    temp,
                    max: null,
                    crit: null,
                    severity: computeSeverity('gpu', temp, null, null),
                }],
            });
        }
        return devices;
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw e;
        return [];
    }
}

async function readThermalZonesFallback(cancellable) {
    const names = (await listDirectoryNames(THERMAL_DIR, cancellable))
        .filter(n => /^thermal_zone\d+$/.test(n))
        .sort((a, b) => Number.parseInt(a.slice(12), 10) - Number.parseInt(b.slice(12), 10));

    const results = await Promise.all(names.map(async name => {
        const dirPath = `${THERMAL_DIR}/${name}`;
        const [type, rawTemp] = await Promise.all([
            readTextFile(`${dirPath}/type`, cancellable),
            readTextFile(`${dirPath}/temp`, cancellable),
        ]);
        const temp = parseMillidegrees(rawTemp);
        if (!isValidTemp(temp))
            return null;

        const label = type || name;
        const lower = label.toLowerCase();
        const category = (lower.includes('cpu') || lower.includes('pkg') || lower.includes('tcpu'))
            ? 'cpu'
            : 'other';

        return {
            hwmonName: name,
            driverName: label,
            category,
            deviceName: null,
            bootVga: false,
            sensors: [{
                index: 1,
                label,
                rawLabel: label,
                temp,
                max: null,
                crit: null,
                severity: computeSeverity(category, temp, null, null),
            }],
        };
    }));

    return results.filter(r => r !== null);
}

function buildGroupedResult(devices) {
    const byCategory = new Map();

    // Sort GPUs so discrete / primary boot GPU appears first.
    devices.sort((a, b) => {
        const catDiff = (CATEGORY_META[a.category]?.order ?? 99) -
            (CATEGORY_META[b.category]?.order ?? 99);
        if (catDiff !== 0)
            return catDiff;
        if (a.category === 'gpu' && b.category === 'gpu') {
            if (a.bootVga !== b.bootVga)
                return a.bootVga ? -1 : 1;
            if (a.sensors.length !== b.sensors.length)
                return b.sensors.length - a.sensors.length;
        }
        return a.hwmonName.localeCompare(b.hwmonName, undefined, {numeric: true});
    });

    // Number unnamed memory DIMM sensors nicely (DIMM 1, DIMM 2, ...).
    let dimmCounter = 0;
    for (const dev of devices) {
        if (dev.category === 'memory') {
            for (const sensor of dev.sensors) {
                if (!sensor.rawLabel) {
                    dimmCounter += 1;
                    sensor.label = `DIMM ${dimmCounter}`;
                }
            }
        }
    }

    // Assign a stable, unique key to every sensor for persistence/filtering.
    const seenKeys = new Map();
    for (const dev of devices) {
        for (const sensor of dev.sensors) {
            const baseKey = `${dev.category}|${dev.driverName}|${dev.deviceName ?? ''}|${sensor.index}|${sensor.label}`;
            const count = (seenKeys.get(baseKey) ?? 0) + 1;
            seenKeys.set(baseKey, count);
            sensor.key = count === 1 ? baseKey : `${baseKey}#${count}`;
        }
    }

    for (const dev of devices) {
        if (!byCategory.has(dev.category)) {
            const meta = CATEGORY_META[dev.category] ?? CATEGORY_META.other;
            byCategory.set(dev.category, {
                id: dev.category,
                title: meta.title,
                order: meta.order,
                devices: [],
            });
        }
        byCategory.get(dev.category).devices.push(dev);
    }

    const groups = [...byCategory.values()].sort((a, b) => a.order - b.order);

    // Pick a concise summary (primary CPU + primary GPU) for quick glance display,
    // and mark them as primary so default settings only enable those sensors.
    const primaryCpu = findPrimarySensor(byCategory.get('cpu'));
    if (primaryCpu)
        primaryCpu.isPrimary = true;

    const primaryGpu = findPrimarySensor(byCategory.get('gpu'));
    if (primaryGpu)
        primaryGpu.isPrimary = true;

    return {
        groups,
        summary: {
            cpu: primaryCpu ? primaryCpu.temp : null,
            gpu: primaryGpu ? primaryGpu.temp : null,
        },
        timestamp: GLib.DateTime.new_now_local(),
    };
}

export async function readAllSensorsAsync(cancellable = null) {
    const hwmonNames = (await listDirectoryNames(HWMON_DIR, cancellable))
        .filter(n => /^hwmon\d+$/.test(n))
        .sort((a, b) => Number.parseInt(a.slice(5), 10) - Number.parseInt(b.slice(5), 10));

    let devices = (await Promise.all(
        hwmonNames.map(name => readHwmonDevice(name, cancellable))
    )).filter(d => d !== null);

    const hasNvidiaHwmon = devices.some(d => d.driverName.toLowerCase() === 'nvidia');
    if (!hasNvidiaHwmon) {
        const nvidiaDevices = await readNvidiaSmi(cancellable);
        devices = devices.concat(nvidiaDevices);
    }

    if (devices.length === 0)
        devices = await readThermalZonesFallback(cancellable);

    return buildGroupedResult(devices);
}

export function formatTemperature(celsius, useFahrenheit = false) {
    if (useFahrenheit) {
        const f = celsius * 9 / 5 + 32;
        return `${f.toFixed(1)} °F`;
    }
    return `${celsius.toFixed(1)} °C`;
}
