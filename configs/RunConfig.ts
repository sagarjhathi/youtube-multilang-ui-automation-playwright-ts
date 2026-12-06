import runconfig from "./runconfig.json";

/**
 * Reads run settings from configs/runconfig.json.
 * An environment variable with the same name as the key wins over the file,
 * so CI can override any value without editing the file.
 */
const values: Record<string, unknown> = runconfig;

/** Raw value for the key: environment variable first, then the file. Undefined if neither has it. */
function getRaw(key: string): string | undefined {
    const fromEnv = process.env[key];
    if (fromEnv !== undefined && fromEnv.trim() !== "") {
        return fromEnv.trim();
    }
    const fromFile = values[key];
    if (fromFile === undefined || fromFile === null) {
        return undefined;
    }
    return String(fromFile).trim();
}

/** True when the run is a scheduled / CI (cron) run. Controlled by the IS_CRON environment variable. */
export function isCron(): boolean {
    return (process.env.IS_CRON ?? "").trim().toLowerCase() === "true";
}

/** "CI" on a cron run, otherwise "". Appended to keys that have a CI version. */
export function keySuffix(): string {
    return isCron() ? "CI" : "";
}

export function getBoolean(key: string, defaultValue = false): boolean {
    const raw = getRaw(key);
    if (raw === undefined) {
        return defaultValue;
    }
    return raw.toLowerCase() === "true";
}

export function getInt(key: string, defaultValue = 0): number {
    const raw = getRaw(key);
    if (raw === undefined) {
        return defaultValue;
    }
    const number = parseInt(raw, 10);
    if (Number.isNaN(number)) {
        // A typo must not turn into a count of 0 and a test that checks nothing.
        throw new Error("Run setting \"" + key + "\" must be a number but is \"" + raw + "\"");
    }
    return number;
}
