import { test } from "@playwright/test";
import { getBoolean, getInt, isCron, keySuffix } from "../configs/RunConfig";

/** Title of the running test, used as a prefix in log messages. "no-test" outside a test. */
function testName(): string {
    try {
        return test.info().title;
    } catch {
        return "no-test";
    }
}

/** Row-count override for the language-driven tests (runconfig.json: runForAllLanguages / languageCount). */
export function languageCountToRun(fullRowCount: number): number {
    const suffix = keySuffix();
    const runForAllLanguages = getBoolean("runForAllLanguages" + suffix, false);
    const languageCount = getInt("languageCount" + suffix);
    requireCountOfAtLeastOne(runForAllLanguages, "languageCount" + suffix, languageCount);
    requireCountWithinRows(runForAllLanguages, "languageCount" + suffix, languageCount, fullRowCount);

    return resolveIterationCount(runForAllLanguages, languageCount, fullRowCount);
}

/** Row-count override for the location-driven tests (runconfig.json: runForAllLocations / locationCount). */
export function locationCountToRun(fullRowCount: number): number {
    const suffix = keySuffix();
    const runForAllLocations = getBoolean("runForAllLocations" + suffix, false);
    const locationCount = getInt("locationCount" + suffix);
    requireCountOfAtLeastOne(runForAllLocations, "locationCount" + suffix, locationCount);
    requireCountWithinRows(runForAllLocations, "locationCount" + suffix, locationCount, fullRowCount);

    return resolveIterationCount(runForAllLocations, locationCount, fullRowCount);
}

/**
 * Which rows of the location list one country test checks: [start, end).
 * The list is split at its real middle (ceil(total / 2), the same split the test names use). The first half starts at row 0,
 * the second half starts at the middle, so a small count (a push run checks 10) still takes locations from BOTH halves of the list.
 * With count == total this gives the whole list: first half 0 to middle, second half middle to the end.
 */
export function locationRange(half: "first" | "second", count: number, total: number): [number, number] {
    const middle = Math.ceil(total / 2);
    const firstHalfCount = Math.ceil(count / 2);
    if (half === "first") {
        return [0, Math.min(firstHalfCount, middle)];
    }
    return [middle, Math.min(middle + (count - firstHalfCount), total)];
}

/** A count below 1 would make the loop run zero times and the test pass having checked nothing, so it stops the test. Not needed when "run for all" is on (the count is ignored then). */
function requireCountOfAtLeastOne(runForAll: boolean, key: string, count: number): void {
    if (!runForAll && count < 1) {
        throw new Error("Run setting \"" + key + "\" must be 1 or more but is \"" + count + "\" (runForAll is off)");
    }
}

/** A count above the number of rows would send the loop past the end of the data, so it stops the test with the numbers in the message instead of a crash on a row that does not exist. Not needed when "run for all" is on. */
function requireCountWithinRows(runForAll: boolean, key: string, count: number, fullRowCount: number): void {
    if (!runForAll && count > fullRowCount) {
        throw new Error("Run setting \"" + key + "\" is " + count + " but there are only " + fullRowCount + " rows (runForAll is off); lower it or turn runForAll on");
    }
}

/** Applies the "run for all" switch to an already-read count. The callers read and name their own runconfig.json keys. */
function resolveIterationCount(runForAll: boolean, overrideCount: number, fullRowCount: number): number {
    console.log("[" + testName() + "] Execution is "
        + (isCron() ? "scheduled type /CRON Job on CI" : "Not CRON Job")
        + " Hence referring to " + (isCron() ? "CI" : "normal") + " keys from runconfig.json");

    if (runForAll) {
        console.log("[" + testName() + "] Run for all is on, row count is == " + fullRowCount);
        return fullRowCount;
    }

    console.log("[" + testName() + "] Row count is == " + overrideCount);
    return overrideCount;
}
