import * as fs from "fs";
import { test, expect, Page, TestInfo } from "@playwright/test";
import SafeActions from "../utils/SafeActions";
import { LoopGuard } from "../utils/LoopGuard";
import { softCheck, stopCollecting, startCollecting, pendingCount, discardPendingChecks } from "../utils/SoftChecks";
import { allowedVersions, alternativesUsedBy, removeOptionalEntries, normalizeForCompare, checkDetectedLanguage } from "../utils/LanguageChecks";
import { readJson, readJsonByName } from "../utils/ReadJSON";
import { languageCountToRun, locationCountToRun, locationRange } from "../utils/RunSize";
import YtLandingPage from "../pages/YtLandingPage";
import { attachShot, cleanName } from "../utils/Evidence";

/**
 * Offline tests: they make every fallback mechanism of the project actually run, on purpose, and check what it does.
 * No YouTube and no network: the pages are small fakes with the same tags the locators use, so it takes about a minute.
 * Run with:  npx playwright test tests/FallbackMechanisms.spec.ts
 * (CI runs this file first, in the offline-checks job; the shards of YtMasterSafeActions.spec.ts start only if it passes.)
 *
 *   M = SafeActions   L = LoopGuard / SoftChecks   P = page-state helpers   H = allowed side menu versions   W = whole-test retry
 *   D = the data files (not a fallback, but cheap to check here and it gates CI the same way)
 *   S = screenshot evidence of failures (utils/Evidence.ts): the picture has to show the page as it was checked
 *
 * How the tests work:
 *   - M, L and P use a fake page that is served at https://fake.test/ (or put in with page.setContent). The fake page breaks on purpose
 *     (an element that is late, a click that is ignored, a menu that fills up slowly) and the test checks how the code reacts.
 *   - The code writes a log line when a fallback fires, so a test often asserts that line (logged("...")). If you change a log
 *     message in utils/ or pages/, the test that looks for it has to change too, that is on purpose: it proves the fallback fired.
 *   - Some tests wait for real time (a late element, a slow menu). The delays are chosen with a wide margin; they are explained where used.
 *   - References like "run #47" or "Java 10-28 17:30" are CI runs and Java reports, explained in docs/26 and docs/29.
 */

test.use({ launchOptions: { slowMo: 0 }, actionTimeout: 3000 });     // the fakes are fast, no slowMo needed
test.describe.configure({ retries: 1 });                             // same as the CI spec, W1 relies on it

// ---------------------------------------------------------------- helpers

let logs: string[] = [];
const originalLog = console.log;

test.beforeEach(() => {
    logs = [];
    console.log = (...args: unknown[]) => {
        logs.push(args.join(" "));
        originalLog(...args);
    };
});

test.afterEach(() => {
    console.log = originalLog;
    stopCollecting();
});

const logged = (text: string) => logs.some(line => line.includes(text));
const strip = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

/**
 * Failures that a scenario is SUPPOSED to produce: returns their first lines and takes them out of the test result.
 *
 * Why this exists: softCheck and LoopGuard report a problem by recording a failure on the running test (like expect.soft).
 * A scenario such as "an item fails twice" therefore makes the test itself fail, although that is exactly what it checks.
 * So the scenario reads the recorded failures, asserts on them, and then clears them and sets the status back to passed.
 * Anything that is NOT cleared this way (for example a failure from a different line) still fails the test.
 */
function takeExpectedFailures(): string[] {
    const errors = test.info().errors;
    const messages = errors.map(error => strip(error.message ?? "").split("\n")[0].replace(/^Error: /, "").trim());
    errors.splice(0, errors.length);
    test.info().status = "passed";          // the first soft failure set the status to failed, these failures were expected
    return messages;
}

/** Serves a fake page at https://fake.test/ ; the function gets the number of the load (1 = first load, 2 = after a reload). */
async function serveFake(page: Page, html: (load: number) => string) {
    let loads = 0;
    await page.route("https://fake.test/**", route => {
        loads++;
        return route.fulfill({ contentType: "text/html", body: html(loads) });
    });
    await page.goto("https://fake.test/");
    return { loads: () => loads };
}

/** Page script for the fake pages: counts the clicks on the element with id "b" in window.clicks (read it with clicks(page)). */
const COUNT_CLICKS_ON_B = "window.clicks = 0; document.getElementById('b').addEventListener('click', () => window.clicks++);";

/** How often the element with id "b" was clicked on the fake page (0 when the page has no counter). */
const clicks = (page: Page) => page.evaluate(() => (window as unknown as { clicks?: number }).clicks ?? 0);

/** Runs an action that has to fail and returns its error; the test fails here if the action passes. */
async function failureOf(action: Promise<unknown>): Promise<Error> {
    let failure = undefined as Error | undefined;
    await action.catch(error => { failure = error as Error; });
    if (!failure) {
        throw new Error("The action was expected to fail, but it passed");
    }
    return failure;
}

/** Asserts that nothing was recorded as a failure of the running test (no failed soft check, no failed item). */
function expectNoFailures() {
    expect(test.info().errors.length, "no failure should be recorded for this scenario").toBe(0);
}

/**
 * The loop of the CI spec, in short: try the item; if it passes tell LoopGuard; if it fails ask LoopGuard whether to run it again
 * (it runs the recovery first). Each item gets at most one retry, and the loop stops when LoopGuard says so.
 * The body gets the item and the attempt number (1 = first try, 2 = the retry). Returns how often each item ran.
 */
async function runLoop(guard: LoopGuard, items: string[], body: (item: string, attempt: number) => Promise<void>, recovery: () => Promise<void> = async () => {}) {
    const ran: Record<string, number> = {};
    let index = 0;
    while (index < items.length && !guard.shouldStop()) {
        const item = items[index];
        ran[item] = (ran[item] ?? 0) + 1;
        try {
            await body(item, ran[item]);
            guard.itemPassed(item);
            index++;                                            // done, go to the next item
        } catch (error) {
            const runAgain = await guard.retryAfterFailure(item, error, recovery);
            if (!runAgain) {
                index++;                                        // failed for good, go to the next item
            }                                                   // otherwise the same index runs again
        }
    }
    return ran;
}


// ================================================================ M: SafeActions

test("M1 SafeActions: an element that shows up late is clicked on a later attempt (no refresh needed)", async ({ page }) => {
    await serveFake(page, () => `<button id="b" style="display:none">go</button><script>${COUNT_CLICKS_ON_B}</script>`);
    await page.evaluate(() => { setTimeout(() => { document.getElementById("b")!.style.display = "block"; }, 1200); });      // appears 1.2 s from now

    // each attempt waits 700 ms and the button shows up after 1200 ms, so the first attempt fails and a later one clicks it
    await new SafeActions(page, 700, 3).safeClick(page.locator("#b"));

    expect(await clicks(page)).toBe(1);
    expect(logged("Click failed (attempt 1)")).toBe(true);
    expect(logged("refreshing the page")).toBe(false);
});

test("M2 SafeActions: the page is refreshed after the second failed attempt and the third attempt works", async ({ page }) => {
    // the first load has no button, every load after the reload has it
    const site = await serveFake(page, load => load < 2
        ? `<div>nothing here yet</div>`
        : `<button id="b">go</button><script>${COUNT_CLICKS_ON_B}</script>`);

    await new SafeActions(page, 500, 3).safeClick(page.locator("#b"));

    expect(logged("Attempt 2 failed, refreshing the page")).toBe(true);
    expect(site.loads()).toBe(2);
    expect(await clicks(page)).toBe(1);
});

test("M3 SafeActions: a native click that is blocked falls back to a DOM click", async ({ page }) => {
    // an invisible full-size div (z-index 9) covers the button, so a real mouse click lands on the div and Playwright refuses it
    await serveFake(page, () => `<button id="b" style="position:absolute;left:10px;top:10px">go</button>
        <div style="position:absolute;left:0;top:0;width:300px;height:200px;z-index:9"></div>
        <script>${COUNT_CLICKS_ON_B}</script>`);

    await new SafeActions(page, 1000, 3).safeClick(page.locator("#b"));

    expect(logged("Native click failed (attempt 1), trying a DOM click")).toBe(true);
    expect(await clicks(page)).toBe(1);
});

test("M4 SafeActions: when every attempt fails the error is ONE line with action, element, reason and page", async ({ page }) => {
    await serveFake(page, () => `<div>no button</div>`);

    const error = await failureOf(new SafeActions(page, 300, 2).safeClick(page.locator("#nope")));

    const message = error.message;
    expect(message.includes("\n")).toBe(false);
    expect(message).toContain("Click failed after 2 attempts");
    expect(message).toContain("| element=");
    expect(message).toContain("| reason=");
    expect(message).toContain("| page=https://fake.test/");
});

test("M5 SafeActions: safeFindElements returns only the elements that are ready, and throws when none is", async ({ page }) => {
    await serveFake(page, () => `<ul><li class="e">a</li><li class="e" style="display:none">b</li><li class="e">c</li></ul>`);
    const safe = new SafeActions(page, 500, 2);

    const ready = await safe.safeFindElements(page.locator(".e"));
    expect(ready.length).toBe(2);

    const error = await failureOf(safe.safeFindElements(page.locator(".missing")));
    expect(error.message).toContain("Find elements failed after 2 attempts");
});

test("M6 SafeActions: safeDomClick clicks even when the element is covered", async ({ page }) => {
    await serveFake(page, () => `<button id="b">go</button><div style="position:fixed;inset:0;z-index:9"></div>
        <script>${COUNT_CLICKS_ON_B}</script>`);

    await new SafeActions(page, 1000, 2).safeDomClick(page.locator("#b"));

    expect(await clicks(page)).toBe(1);
});


// ================================================================ L: LoopGuard and SoftChecks

test("L1 LoopGuard: an item that fails once is repeated after the recovery and passes on the retry", async () => {
    const guard = new LoopGuard();
    let recoveries = 0;

    const ran = await runLoop(guard, ["a", "b", "c"], async (item, attempt) => {
        if (item === "b" && attempt === 1) throw new Error("click timed out");
    }, async () => { recoveries++; });
    guard.logSummary(3);

    expect(ran).toEqual({ a: 1, b: 2, c: 1 });
    expect(recoveries).toBe(1);
    expect(logged("b passed on the retry")).toBe(true);
    expect(logged("Summary | completed 3 of 3 | 1 passed on the retry")).toBe(true);
    expectNoFailures();
});

test("L2 SoftChecks: the failed check of an attempt that is run again is dropped (the Vietnamese case)", async () => {
    const guard = new LoopGuard();

    await runLoop(guard, ["vi"], async (_item, attempt) => {
        softCheck(attempt === 1 ? "unknown" : "vietnamese", "vietnamese", "detection wrong for vi");   // fails on the first attempt only
        if (attempt === 1) throw new Error("click timed out after the check");
    });
    guard.logSummary(1);

    expect(logged("1 failed check(s) of the first attempt dropped")).toBe(true);
    expect(logged("failed checks of first attempts dropped: 1")).toBe(true);
    expectNoFailures();
});

test("L3 SoftChecks: a failed check on an attempt that finishes is NOT dropped and fails the test", async () => {
    const guard = new LoopGuard();

    await runLoop(guard, ["x"], async () => { softCheck("wrong text", "right text", "Side menu text is wrong for x"); });
    guard.logSummary(1);

    expect(takeExpectedFailures()).toEqual(["Side menu text is wrong for x"]);
});

test("L4 LoopGuard: an item that fails twice is recorded with its error, and the loop goes on", async () => {
    const guard = new LoopGuard();

    const ran = await runLoop(guard, ["a", "bad", "c"], async item => {
        if (item === "bad") throw new Error("Click failed after 3 attempts | element=x | reason=y | page=z");
    });
    guard.logSummary(3);

    expect(ran).toEqual({ a: 1, bad: 2, c: 1 });
    const failures = takeExpectedFailures();
    expect(failures).toEqual(["Failed at bad (also failed on retry) | Click failed after 3 attempts | element=x | reason=y | page=z"]);
    expect(logged("completed 2 of 3")).toBe(true);
    expect(logged("1 items failed")).toBe(true);
});

test("L5 LoopGuard: 5 failures in a row (element or code) stop the loop", async () => {
    const guard = new LoopGuard();

    const ran = await runLoop(guard, ["1", "2", "3", "4", "5", "6", "7"], async () => { throw new Error("element not found"); });
    guard.logSummary(7);

    expect(guard.shouldStop()).toBe(true);
    expect(Object.keys(ran)).toEqual(["1", "2", "3", "4", "5"]);          // items 6 and 7 were never tried
    const failures = takeExpectedFailures();
    expect(failures.filter(f => f.startsWith("Failed at")).length).toBe(5);
    expect(failures[failures.length - 1]).toBe("Aborted at 5 | failures in a row: environment=0, element/code=5, remaining items not checked");
});

test("L6 LoopGuard: 3 environment failures in a row stop the loop earlier", async () => {
    const guard = new LoopGuard();

    const ran = await runLoop(guard, ["1", "2", "3", "4", "5"], async () => { throw new Error("page.goto: net::ERR_INTERNET_DISCONNECTED at https://www.youtube.com/"); });
    guard.logSummary(5);

    expect(guard.shouldStop()).toBe(true);
    expect(Object.keys(ran)).toEqual(["1", "2", "3"]);
    const failures = takeExpectedFailures();
    expect(failures[failures.length - 1]).toBe("Aborted at 3 | failures in a row: environment=3, element/code=0, remaining items not checked");
});

test("L7 LoopGuard: a passing item resets the count, so 4 + 4 failures in a row do not abort", async () => {
    const guard = new LoopGuard();
    const failing = new Set(["f1", "f2", "f3", "f4", "g1", "g2", "g3", "g4"]);

    await runLoop(guard, ["f1", "f2", "f3", "f4", "ok", "g1", "g2", "g3", "g4", "last"], async item => {
        if (failing.has(item)) throw new Error("element not found");
    });
    guard.logSummary(10);

    expect(guard.shouldStop()).toBe(false);
    const failures = takeExpectedFailures();
    expect(failures.length).toBe(8);
    expect(failures.some(f => f.startsWith("Aborted"))).toBe(false);
});

test("L8 LoopGuard: a recovery that itself fails is logged and does not stop the loop", async () => {
    const guard = new LoopGuard();

    await runLoop(guard, ["a"], async (_item, attempt) => {
        if (attempt === 1) throw new Error("first try fails");
    }, async () => { throw new Error("reload failed too"); });
    guard.logSummary(1);

    expect(logged("Could not recover the page | reload failed too")).toBe(true);
    expect(logged("a passed on the retry")).toBe(true);
    expectNoFailures();
});

test("L9 LoopGuard: counters are kept per item, a retried item is counted once", async () => {
    const guard = new LoopGuard();

    await runLoop(guard, ["a"], async (_item, attempt) => {
        guard.countForSummary("detection skipped");
        if (attempt === 1) throw new Error("boom");
    });
    guard.logSummary(1);

    expect(logged("detection skipped: 1")).toBe(true);
    expect(logged("detection skipped: 2")).toBe(false);
});

test("L10 LoopGuard.prepareNext: a list that does not open after a PASSED item is not blamed on it, the item is not run again, the recovery runs once", async () => {
    const guard = new LoopGuard();
    let recoveries = 0;
    const ran: Record<string, number> = {};

    // item "a" passes, then opening the list for the next item fails once
    for (const item of ["a", "b"]) {
        ran[item] = (ran[item] ?? 0) + 1;
        guard.itemPassed(item);
        await guard.prepareNext(item, async () => { if (item === "a") throw new Error("Click failed after 3 attempts"); }, async () => { recoveries++; });
    }
    guard.logSummary(2);

    expect(ran, "no item was run twice").toEqual({ a: 1, b: 1 });
    expect(recoveries, "the recovery ran once, only for the failed step (item b's step passed and needed none)").toBe(1);
    expect(logged("Could not get the page ready after a, for the next item | Click failed after 3 attempts")).toBe(true);
    expect(logged("a failed |"), "the passed item is not reported as failed").toBe(false);
    expectNoFailures();

    // the recovery fails as well: logged, no exception, the loop goes on (the next item reports it under its own name)
    logs.length = 0;
    await guard.prepareNext("c", async () => { throw new Error("step failed"); }, async () => { throw new Error("reload failed too"); });
    expect(logged("Could not recover the page | reload failed too")).toBe(true);
    expect(guard.shouldStop()).toBe(false);
    expectNoFailures();
});


// ================================================================ P: page-state helpers (fake YouTube page)

/**
 * Fake of the top bar Settings button and its popup menu (same tag names as the real page, so the locators of YtLandingPage work).
 *   ignoreFirstClick  true = the first click on the gear does nothing (the "missed click" that happens on the real page)
 *   openDelay         ms between the click and the menu rows showing up (0 = at once)
 * A click on an open menu closes it, like the real page; that is why a needless second click would be a bug.
 * The ${...} parts below are filled in by TypeScript before the page runs, so the page sees plain true / false / numbers.
 */
const settingsPage = (opts: { ignoreFirstClick: boolean; openDelay: number }) => `
<ytd-topbar-menu-button-renderer class="style-scope ytd-masthead style-default" id="gear" style="display:block;width:40px;height:20px">gear</ytd-topbar-menu-button-renderer>
<div id="host"></div>
<script>
  window.clicks = 0;
  document.getElementById('gear').addEventListener('click', () => {
    window.clicks++;
    const host = document.getElementById('host');
    if (host.dataset.open === '1') { host.innerHTML = ''; host.dataset.open = '0'; return; }      // a click on an open menu closes it
    if (${opts.ignoreFirstClick} && window.clicks === 1) return;                                  // the first click is missed
    setTimeout(() => { host.dataset.open = '1';
      host.innerHTML = '<ytd-multi-page-menu-renderer><ytd-compact-link-renderer style="display:block;width:100px;height:20px">Language</ytd-compact-link-renderer></ytd-multi-page-menu-renderer>'; }, ${opts.openDelay});
  });
</script>`;

test("P1 settings menu: already open -> no click; slow to open -> waits, no second click; missed click -> clicks again", async ({ page }) => {
    const landing = new YtLandingPage(page);

    await page.setContent(settingsPage({ ignoreFirstClick: false, openDelay: 0 }));
    await page.locator("#gear").click();
    await expect(landing.settingsMenuRow).toBeVisible();
    await landing.recoverSettingsMenuIfClosed();
    expect(await clicks(page)).toBe(1);                       // open: nothing was clicked

    await page.setContent(settingsPage({ ignoreFirstClick: false, openDelay: 1500 }));
    await page.locator("#gear").click();
    await landing.recoverSettingsMenuIfClosed();
    expect(await landing.isSettingsMenuOpen()).toBe(true);
    expect(await clicks(page)).toBe(1);                       // slow: waited, did not click again (that would close it)

    await page.setContent(settingsPage({ ignoreFirstClick: true, openDelay: 0 }));
    await page.locator("#gear").click();                      // missed
    await landing.recoverSettingsMenuIfClosed();
    expect(await landing.isSettingsMenuOpen()).toBe(true);
    expect(await clicks(page)).toBe(2);                       // clicked once more
    expect(logged("Settings menu is not open after the click, clicking the settings button again")).toBe(true);
});

/**
 * Fake of the hamburger button, the logo and the collapsed side menu ("mini guide").
 *   startPressed      true = the page starts with the side menu expanded (aria-pressed="true"), false = it starts collapsed
 *   ignoreFirstClick  true = the first click on the button does nothing (a missed click)
 *   miniDelay         ms until the collapsed entries show up after collapsing (a slow page)
 * Clicking toggles aria-pressed; expanded = no mini entries, collapsed = the mini entries are there.
 */
const guidePage = (opts: { startPressed: boolean; ignoreFirstClick: boolean; miniDelay: number }) => `
<div id="guide-button" style="display:block;width:40px;height:20px"><button id="b" aria-pressed="${opts.startPressed}" style="width:40px;height:20px">menu</button></div>
<ytd-topbar-logo-renderer id="logo">logo</ytd-topbar-logo-renderer>
<ytd-mini-guide-renderer class="style-scope ytd-app" id="mini"></ytd-mini-guide-renderer>
<script>(() => {
  window.clicks = 0;
  const b = document.getElementById('b'), mini = document.getElementById('mini');
  const fill = () => { mini.innerHTML = '<ytd-mini-guide-entry-renderer style="display:block;width:50px;height:20px">Home</ytd-mini-guide-entry-renderer>'; };
  if (${!opts.startPressed}) fill();
  document.getElementById('guide-button').addEventListener('click', () => {
    window.clicks++;
    if (${opts.ignoreFirstClick} && window.clicks === 1) return;
    const pressed = b.getAttribute('aria-pressed') === 'true';
    b.setAttribute('aria-pressed', pressed ? 'false' : 'true');
    if (pressed) setTimeout(fill, ${opts.miniDelay}); else mini.innerHTML = '';
  });
})();</script>`;

test("P2 side menu collapse: already collapsed -> no click; slow mini guide -> no second click; missed click -> clicks again", async ({ page }) => {
    const landing = new YtLandingPage(page);

    await page.setContent(guidePage({ startPressed: false, ignoreFirstClick: false, miniDelay: 0 }));
    await landing.collapseSideMenuIfExpanded();
    expect(await clicks(page)).toBe(0);                       // already collapsed

    // 4000 ms is longer than the 3 s that collapseSideMenuIfExpanded waits for the collapsed entries (a constant in YtLandingPage.ts):
    // the helper has to give up waiting, see that the menu IS collapsed (aria-pressed false), and NOT click again. Change both together.
    await page.setContent(guidePage({ startPressed: true, ignoreFirstClick: false, miniDelay: 4000 }));
    await landing.collapseSideMenuIfExpanded();
    expect(await clicks(page)).toBe(1);                       // collapsed, the entries are only slow: no second click
    expect(await page.locator("#b").getAttribute("aria-pressed")).toBe("false");

    await page.setContent(guidePage({ startPressed: true, ignoreFirstClick: true, miniDelay: 0 }));
    await landing.collapseSideMenuIfExpanded();
    expect(await clicks(page)).toBe(2);                       // first click missed, clicked once more
    expect(await page.locator("#b").getAttribute("aria-pressed")).toBe("false");
    expect(logged("Side menu did not collapse after the click, clicking the menu button again")).toBe(true);
});

test("P3 stable read: a side menu that is still filling up is read in full, not after the first 5 entries", async ({ page }) => {
    await page.setContent(`<div id="m"></div><script>(() => {
      const names = ['Home','Shorts','Subs','You','History','Music','Movies','Premium','Kids','Notifications'];
      let i = 0;
      const add = () => { const e = document.createElement('ytd-guide-entry-renderer'); e.className = 'style-scope ytd-guide-section-renderer';
        e.textContent = names[i++]; document.getElementById('m').appendChild(e);
        if (i < 5) setTimeout(add, 10); else if (i < names.length) setTimeout(add, 300); };
      add();
    })();</script>`);

    const text = await new YtLandingPage(page).readExpandedSideMenu();

    expect(text).toBe("Home Shorts Subs You History Music Movies Premium Kids Notifications");
    expect(logged("The menu was still changing")).toBe(true);
});

/**
 * Fake of the Settings button whose menu opens with an EMPTY row.
 *   growing  true = the row fills in later ("Language" after 0.7 s, "Language Location" after 1.2 s), so a good read has to wait for the final text
 *            false = the row stays empty for ever (readSettingsMenuText has to give up with an error)
 */
const settingsTextPage = (growing: boolean) => `
<ytd-topbar-menu-button-renderer class="style-scope ytd-masthead style-default" id="gear" style="display:block;width:40px;height:20px">gear</ytd-topbar-menu-button-renderer>
<div id="host"></div>
<script>(() => {
  let open = false;
  document.getElementById('gear').addEventListener('click', () => {
    const host = document.getElementById('host');
    if (open) { host.innerHTML = ''; open = false; return; }
    open = true;
    host.innerHTML = '<ytd-multi-page-menu-renderer><ytd-compact-link-renderer style="display:block;width:100px;height:20px"> </ytd-compact-link-renderer></ytd-multi-page-menu-renderer>';
    const row = host.querySelector('ytd-compact-link-renderer');
    if (${growing}) { setTimeout(() => { row.textContent = 'Language'; }, 700); setTimeout(() => { row.textContent = 'Language Location'; }, 1200); }
  });
})();</script>`;

test("P4 settings text: read until it is not empty and stable; a text that stays empty is an error", async ({ page }) => {
    const landing = new YtLandingPage(page);

    await page.setContent(settingsTextPage(true));
    expect(await landing.readSettingsMenuText()).toBe("Language Location");

    await page.setContent(settingsTextPage(false));
    const error = await failureOf(landing.readSettingsMenuText());
    expect(error.message).toContain("Read the settings menu text but it is empty");
});

test("P6 collapsed menu: drawn labels are the usual variant, aria-labels the icon-only variant, neither is an error", async ({ page }) => {
    const landing = new YtLandingPage(page);
    const entry = (inner: string) => '<ytd-mini-guide-entry-renderer style="display:block;width:50px;height:20px">' + inner + '</ytd-mini-guide-entry-renderer>';
    const mini = (entries: string) => '<ytd-mini-guide-renderer class="style-scope ytd-app">' + entries + '</ytd-mini-guide-renderer>';
    // the structure read live by the Java twin on 2026-12-19: <a id="endpoint" aria-label="Home"> inside the entry, the visible label is not drawn
    const iconOnly = (word: string) => entry('<a id="endpoint" aria-label="' + word + '"><span style="display:none">' + word + '</span></a>');

    // the usual menu: the labels are drawn
    await page.setContent(mini(entry("Home") + entry("Shorts")));
    expect(await landing.readCollapsedSideMenu()).toEqual({ text: "Home Shorts", variant: "usual" });

    // the icon-only variant (CI runs #145 to #151): no visible text, the words are the aria-labels of the links
    await page.setContent(mini(iconOnly("Home") + iconOnly("Shorts") + iconOnly("More")));
    expect(await landing.readCollapsedSideMenu()).toEqual({ text: "Home Shorts More", variant: "icon-only" });

    // neither visible text nor an aria-label: still an error that names the problem, and the entries are logged (log only)
    await page.setContent(mini(entry('<span style="display:none">Home</span>') + entry('<span style="display:none">Shorts</span>')));
    const error = await failureOf(landing.readCollapsedSideMenu());
    expect(error.message).toContain("Read the collapsed side menu text but it is empty");
    expect(logged("Collapsed menu without drawn labels | html lang=null | 2 entries | Home [aria=null, title=null] | Shorts [aria=null, title=null]")).toBe(true);

    // the capture log reads the aria-label of the LINK (the entry itself has none)
    logs.length = 0;
    await page.setContent(mini(entry('<a id="endpoint"><span style="display:none">Home</span></a>') + entry('<a id="endpoint" aria-label="  "></a>')));
    await failureOf(landing.readCollapsedSideMenu());
    expect(logged("2 entries | Home [aria=null, title=null] |  [aria=  , title=null]")).toBe(true);
});

test("P7 new side menu layout: the More group is opened once, the More row is not read, a usual menu is left alone", async ({ page }) => {
    const landing = new YtLandingPage(page);
    const entry = (text: string, cls = "style-scope ytd-guide-section-renderer") =>
        '<ytd-guide-entry-renderer class="' + cls + '" style="display:block;width:80px;height:20px">' + text + '</ytd-guide-entry-renderer>';
    const clicks = () => page.evaluate(() => (window as unknown as { moreClicks: number }).moreClicks);

    // The structure of the new menu as read from a Playwright trace of the live page (2026-12-18, confirmed by CI run #148):
    // a collapsible section whose header entry (#header-entry) is the More row and whose folded entries are in #section-items.
    await page.setContent('<ytd-guide-section-renderer>' + entry("Home") + entry("Shorts") + entry("Subs") +
      '<ytd-guide-collapsible-section-entry-renderer>' +
        '<div id="header"><ytd-guide-entry-renderer id="header-entry" style="display:block;width:80px;height:20px">More</ytd-guide-entry-renderer></div>' +
        '<div id="section-items-wrapper"><div id="section-items" style="display:none">' + entry("Premium", "style-scope ytd-guide-collapsible-section-entry-renderer") + entry("Kids", "style-scope ytd-guide-collapsible-section-entry-renderer") + '</div></div>' +
      '</ytd-guide-collapsible-section-entry-renderer></ytd-guide-section-renderer>' +
      '<script>let clicks = 0; document.getElementById("header-entry").addEventListener("click", () => { clicks++; window.moreClicks = clicks;' +
        'const items = document.getElementById("section-items"); items.style.display = items.style.display === "none" ? "block" : "none"; });</script>');

    expect(await landing.isNewSideMenuLayout()).toBe(true);
    expect(await landing.readNewLayoutSideMenu(), "the More row itself is not part of the text").toBe("Home Shorts Subs Premium Kids");
    expect(await clicks()).toBe(1);
    expect(await landing.isNewSideMenuLayout(), "stays true after More is open").toBe(true);

    expect(await landing.readNewLayoutSideMenu()).toBe("Home Shorts Subs Premium Kids");
    expect(await clicks(), "already open: no second click (it would fold the group again)").toBe(1);

    // the usual full menu: no More row, nothing is clicked, the usual read is unchanged
    await page.setContent('<ytd-guide-section-renderer>' + entry("Home") + entry("Shorts") + entry("Subs") + entry("You") + '</ytd-guide-section-renderer>');
    expect(await landing.isNewSideMenuLayout()).toBe(false);
    expect(await landing.readExpandedSideMenu()).toBe("Home Shorts Subs You");
});

test("P8 layout check: a More row that is drawn late is waited for, a usual menu is believed only when it has more than 3 entries, an unknown menu is an error", async ({ page }) => {
    // nightly run #155: the check ran while only Home, Shorts and Subscriptions were drawn, answered "usual", and the usual read failed
    const landing = new YtLandingPage(page);
    const entry = (text: string) => '<ytd-guide-entry-renderer class="style-scope ytd-guide-section-renderer" style="display:block;width:80px;height:20px">' + text + '</ytd-guide-entry-renderer>';
    const three = entry("Home") + entry("Shorts") + entry("Subs");
    const moreGroup = '<ytd-guide-collapsible-section-entry-renderer><ytd-guide-entry-renderer id="header-entry" style="display:block;width:80px;height:20px">More</ytd-guide-entry-renderer></ytd-guide-collapsible-section-entry-renderer>';
    // the same page, with something added to it after 1.5 seconds
    const lateAdd = (html: string) => '<ytd-guide-section-renderer id="menu">' + three + '</ytd-guide-section-renderer>' +
      '<script>setTimeout(() => { document.getElementById("menu").insertAdjacentHTML("beforeend", ' + JSON.stringify(html) + '); }, 1500);</script>';

    // the More row appears late: not "usual" after the first look, but "new" once it is drawn
    await page.setContent(lateAdd(moreGroup));
    expect(await landing.isNewSideMenuLayout(), "More row drawn after 1.5 s").toBe(true);

    // the usual menu fills up late (a 4th entry): "usual", but only once it has more than 3 entries
    await page.setContent(lateAdd(entry("You")));
    expect(await landing.isNewSideMenuLayout(), "4th usual entry drawn after 1.5 s").toBe(false);

    // a full usual menu is answered at once
    await page.setContent('<ytd-guide-section-renderer>' + three + entry("You") + '</ytd-guide-section-renderer>');
    const started = Date.now();
    expect(await landing.isNewSideMenuLayout()).toBe(false);
    expect(Date.now() - started, "a menu that is already drawn is not waited for").toBeLessThan(1000);

    // only 3 entries and no More row, and it stays so: the answer is unknown, which is an error and never a silent "usual"
    await page.setContent('<ytd-guide-section-renderer>' + three + '</ytd-guide-section-renderer>');
    await expect(landing.isNewSideMenuLayout()).rejects.toThrow("Could not tell the side menu layout");
});

test("P9 search box: the usual <input> and the \"Ask YouTube\" <textarea> are both found and typed into, another field is not taken", async ({ page }) => {
    // nightly run #157: the box was a <textarea>, the locator wanted an <input>, and openLandingPage waited 30 s for nothing
    const landing = new YtLandingPage(page);
    const inputBox = '<input class="ytSearchboxComponentInput yt-searchbox-input title" name="search_query" placeholder="Search">';
    const textareaBox = '<textarea class="ytSearchboxComponentInput ytSearchboxComponentInputTextArea yt-searchbox-input title" name="search_query" role="combobox" rows="1" placeholder="Search or ask a question"></textarea>';

    await page.setContent(inputBox);
    await landing.searchBox.waitFor({ timeout: 2000 });
    await landing.typeInSearchBox("youtube");
    expect(await landing.searchBox.inputValue(), "the usual input").toBe("youtube");

    await page.setContent(textareaBox);
    await landing.searchBox.waitFor({ timeout: 2000 });
    await landing.typeInSearchBox("youtube");
    expect(await landing.searchBox.inputValue(), "the Ask YouTube textarea").toBe("youtube");

    // other fields of the page are not the search box (a wrong box typed into would be a silent wrong test)
    await page.setContent('<input class="someOtherInput" placeholder="Search"><textarea class="comment-box"></textarea><textarea class="ytSearchboxComponentInput">no yt-searchbox-input class</textarea>');
    expect(await landing.searchBox.count()).toBe(0);
});

test("P10 location rows: the lazy row at a position is the same row getLocationRows gives (rows without text and hidden rows left out)", async ({ page }) => {
    // B-13: pickLocation used to read every row for each pick; locationAt finds the row without reading any
    const landing = new YtLandingPage(page);
    const row = (text: string, style = "") => '<ytd-compact-link-renderer style="display:block;height:20px;' + style + '" onclick="window.picked = this.innerText.trim()">' + text + '</ytd-compact-link-renderer>';
    await page.setContent('<yt-multi-page-menu-section-renderer class="style-scope ytd-multi-page-menu-renderer">' +
      row("Algeria") + row("   ") + row("Belgium") + row("Hidden", "display:none") + row("") + row("Chile") + row("Denmark") + '</yt-multi-page-menu-section-renderer>');

    const rows = await landing.getLocationRows();
    expect(rows.length, "rows with a text that are visible").toBe(4);
    for (let k = 0; k < rows.length; k++) {
        expect((await landing.locationAt(k).innerText()).trim(), "position " + k).toBe((await rows[k].innerText()).trim());
    }
    expect((await landing.locationAt(2).innerText()).trim()).toBe("Chile");
    expect(await landing.locationAt(4).count(), "a position past the end is no row").toBe(0);

    await landing.locationAt(2).click();
    expect(await page.evaluate(() => (window as unknown as { picked?: string }).picked), "the click lands on the same row").toBe("Chile");
    expect(logged("Fetched the location list, count = 4 in ")).toBe(true);
});

test("P5 the item loop, end to end: an empty settings read plus a failing click are repeated and the test passes", async ({ page }) => {
    // the Vietnamese case of run #47 on a fake page: attempt 1 reads an empty text (failed check) and then a click fails
    const landing = new YtLandingPage(page);
    const guard = new LoopGuard();

    await runLoop(guard, ["vi"], async (_item, attempt) => {
        await page.setContent(settingsTextPage(attempt > 1));
        let text = "";
        try { text = await landing.readSettingsMenuText(); } catch { text = ""; }
        softCheck(text !== "" ? "vietnamese" : "unknown", "vietnamese", "Language of the settings menu text is wrong for vi");
        if (attempt === 1) await new SafeActions(page, 300, 1).safeClick(page.locator("#not-there"));     // the click that times out
    });
    guard.logSummary(1);

    expect(logged("failed check(s) of the first attempt dropped")).toBe(true);
    expectNoFailures();
});


// ================================================================ H: allowed versions of the side menu text

const sideMenuRows = readJson("expectedSideMenuExpanded.json");

/** The allowed texts of a language, built from its row in the data file. */
function allowedTexts(language: string): string[] {
    const row = sideMenuRows.find((candidate: { [column: string]: string }) => candidate["Language"] === language);
    // only the placeholders of the usual text, same as the test: {charts} belongs to the new layout text
    return allowedVersions(row["Expected Text"], alternativesUsedBy(row["Expected Text"], row["Alternatives"])).map(version => version.text);
}

/** True when the page text equals one of the allowed texts (the page text is cleaned the way the test cleans it). */
const isAllowed = (language: string, pageText: string) => allowedTexts(language).includes(removeOptionalEntries(pageText));

test("H1 allowedVersions: every placeholder is filled with every option (3 x 2 = 6 texts)", async () => {
    const versions = allowedVersions("Home Shorts {slot} {premium} Kids", {
        slot: ["Live", "Hype", ""],
        premium: ["YouTube Premium", "Try Premium for $0"],
    });

    expect(versions.map(version => version.text)).toEqual([
        "Home Shorts Live YouTube Premium Kids",
        "Home Shorts Live Try Premium for $0 Kids",
        "Home Shorts Hype YouTube Premium Kids",
        "Home Shorts Hype Try Premium for $0 Kids",
        "Home Shorts YouTube Premium Kids",              // the slot is missing: no double space is left
        "Home Shorts Try Premium for $0 Kids",
    ]);
    expect(versions[0].description).toBe("slot=Live premium=YouTube Premium");
    expect(versions[4].description).toBe("slot=(none) premium=YouTube Premium");
});

test("H2 optional entries (YouTube Music, TV, Labs) are removed, other entries stay", async () => {
    expect(removeOptionalEntries("Home YouTube Music Shorts YouTube TV YouTube Labs Kids")).toBe("Home Shorts Kids");
    expect(removeOptionalEntries("Home YouTube Premium YouTube Kids")).toBe("Home YouTube Premium YouTube Kids");
});

test("H3 the texts really seen on the page (CI and Java reports) are allowed: Afrikaans", async () => {
    const start = "Tuis Kortvideo's Intekeninge Myne Geskiedenis Musiek Flieks en TV";
    const end = "YouTube Kids Aangeegeskiedenis";
    const plain = "YouTube Premium";
    const promo = "Probeer Premium vir $0";
    const withLabs = "YouTube Kids YouTube Labs Aangeegeskiedenis";

    // [where this text was seen, the text]: the label shows in the failure message
    const seenOnThePage: [string, string][] = [
        ["V1 the old data (slot word Ophef)",                  `${start} Ophef ${plain} ${end}`],
        ["V2 Live in the slot (CI runs #39 to #53)",           `${start} Regstreeks ${plain} ${end}`],
        ["V3 with Labs (Java report 10-28 17:30)",             `${start} Regstreeks ${plain} ${withLabs}`],
        ["V4 promo + Labs (Java report 10-28 22:27)",          `${start} Regstreeks ${promo} ${withLabs}`],
        ["V5 promo (the sheet of Java 10-29)",                 `${start} Regstreeks ${promo} ${end}`],
        ["slot entry missing (TS run #40, other languages)",   `${start} ${plain} ${end}`],
    ];
    for (const [seen, pageText] of seenOnThePage) {
        expect(isAllowed("Afrikaans", pageText), "should be allowed: " + seen).toBe(true);
    }
});

test("H4 the texts really seen on the page: English (US) and Français (Canada)", async () => {
    const us = "Home Shorts Subscriptions You History Music Movies & TV";
    const canada = "Accueil Shorts Abonnements Vous Historique Musique Films et émissions de télévision";

    // [language, where this text was seen, the text]
    const seenOnThePage: [string, string, string][] = [
        ["English (US)",      "slot word Hype",                    `${us} Hype YouTube Premium YouTube Kids Report history`],
        ["English (US)",      "Live + Labs",                       `${us} Live YouTube Premium YouTube Kids YouTube Labs Report history`],
        ["English (US)",      "Live + promo + Labs",               `${us} Live Try Premium for $0 YouTube Kids YouTube Labs Report history`],
        ["Français (Canada)", "old data (Applaudissement)",        `${canada} Applaudissement YouTube Premium YouTube Kids Historique des rapports`],
        ["Français (Canada)", "Java report 10-28 17:30",           `${canada} Jeux vidéo YouTube Premium YouTube Kids YouTube Labs Historique des rapports`],
        ["Français (Canada)", "Java report 10-28 22:27 (promo)",   `${canada} Jeux vidéo Essayez Premium pour 0 USD YouTube Kids YouTube Labs Historique des rapports`],
        ["Français (Canada)", "slot missing (TS run #40)",         `${canada} YouTube Premium YouTube Kids Historique des rapports`],
    ];
    for (const [language, seen, pageText] of seenOnThePage) {
        expect(isAllowed(language, pageText), language + " should be allowed: " + seen).toBe(true);
    }
});

test("H4b the texts really seen on the page: Deutsch, the movies entry is 'Filme & Shows' or 'Filme & Serien'", async () => {
    const start = "Startseite Shorts Abos Mein YouTube Verlauf Musik";
    const end = "YouTube Kids Meldeverlauf";

    // 'Shows' is the old wording (run #97 and before), 'Serien' is the new one (runs #98 to #100)
    expect(isAllowed("Deutsch", `${start} Filme & Shows Live YouTube Premium ${end}`), "old wording: Shows").toBe(true);
    expect(isAllowed("Deutsch", `${start} Filme & Serien Live YouTube Premium ${end}`), "new wording: Serien").toBe(true);
    expect(isAllowed("Deutsch", `${start} Filme & Serien Live Premium kostenlos ausprobieren ${end}`), "new wording with the promo").toBe(true);
    expect(isAllowed("Deutsch", `${start} Filme & Videos Live YouTube Premium ${end}`), "a third wording must still fail").toBe(false);
});

test("H4c run #121: Azərbaycan home is 'Ev' or 'Əsas səhifə', Svenska 'you' entry is 'Ditt YouTube' or 'Du' (expanded menu)", async () => {
    const az = (home: string, premium: string) => `${home} Shorts Abunəliklər Siz Tarixçə Musiqi Film və TV Canlı ${premium} YouTube Kids Xəbər tarixçəsi`;
    const sv = (you: string, premium: string) => `Hem Shorts Prenumerationer ${you} Historik Musik Filmer och tv Live ${premium} YouTube Kids Rapporthistorik`;

    expect(isAllowed("Azərbaycan", az("Ev", "YouTube Premium")), "az old wording").toBe(true);
    expect(isAllowed("Azərbaycan", az("Əsas səhifə", "0$-a Premium sınayın")), "az new wording as seen in run #121").toBe(true);
    expect(isAllowed("Azərbaycan", az("Ana səhifə", "YouTube Premium")), "az a third wording must fail").toBe(false);
    expect(isAllowed("Svenska", sv("Ditt YouTube", "YouTube Premium")), "sv old wording").toBe(true);
    expect(isAllowed("Svenska", sv("Du", "Få Premium för 0 USD")), "sv new wording as seen in run #121").toBe(true);
    expect(isAllowed("Svenska", sv("Dig", "YouTube Premium")), "sv a third wording must fail").toBe(false);
});

test("H4d run #121: the collapsed menu allows the same two new wordings, every other language stays an exact compare", async () => {
    const rows = readJson("expectedSideMenuCollapsed.json");
    const collapsedAllowed = (language: string, pageText: string) => {
        const row = rows.find((candidate: { [column: string]: string }) => candidate["Language"] === language);
        return allowedVersions(row["Expected Text"], row["Alternatives"] ?? {}, false).map(version => version.text).includes(normalizeForCompare(pageText));
    };

    expect(collapsedAllowed("Azərbaycan", "Ev Shorts Abunəliklər Siz"), "az old wording").toBe(true);
    expect(collapsedAllowed("Azərbaycan", "Əsas səhifə Shorts Abunəliklər Siz"), "az new wording").toBe(true);
    expect(collapsedAllowed("Azərbaycan", "Ana səhifə Shorts Abunəliklər Siz"), "az a third wording must fail").toBe(false);
    expect(collapsedAllowed("Svenska", "Hem Shorts Prenumerationer Ditt YouTube"), "sv old wording").toBe(true);
    expect(collapsedAllowed("Svenska", "Hem Shorts Prenumerationer Du"), "sv new wording").toBe(true);
    expect(collapsedAllowed("Svenska", "Hem Shorts Prenumerationer Dig"), "sv a third wording must fail").toBe(false);

    // Rows without "Alternatives" behave exactly as before: one allowed text, equal to the data text after normalizing.
    for (const row of rows) {
        if (row["Alternatives"]) continue;
        const versions = allowedVersions(row["Expected Text"], {}, false);
        expect(versions.length, row["Language"]).toBe(1);
        expect(versions[0].text, row["Language"]).toBe(normalizeForCompare(row["Expected Text"]));
    }
    // Only the two languages of run #121 have alternatives, so a new one is a deliberate decision.
    expect(rows.filter((row: { [column: string]: unknown }) => row["Alternatives"]).map((row: { [column: string]: string }) => row["Language"]).sort()).toEqual(["Azərbaycan", "Svenska"]);
});

test("H4e collapsed menu (from the Java twin, run #683): the compare is only trimmed, a change elsewhere fails, the data has no empty or repeated option", async () => {
    const rows = readJson("expectedSideMenuCollapsed.json");
    const collapsedTexts = (language: string) => {
        const row = rows.find((candidate: { [column: string]: string }) => candidate["Language"] === language);
        return allowedVersions(row["Expected Text"], row["Alternatives"] ?? {}, false).map(version => version.text);
    };

    // The usual version is first, the other wording comes after it.
    expect(collapsedTexts("Azərbaycan")).toEqual(["Ev Shorts Abunəliklər Siz", "Əsas səhifə Shorts Abunəliklər Siz"]);
    // A change elsewhere in the text still fails (only the listed word may vary).
    expect(collapsedTexts("Azərbaycan").includes("Əsas səhifə Shorts Abunəliklər Sizin"), "a changed word elsewhere").toBe(false);
    expect(collapsedTexts("Azərbaycan").includes("Əsas səhifə Abunəliklər Siz"), "a missing entry").toBe(false);

    // Nothing is stripped from the collapsed text: the expanded cleaning would remove "YouTube Music", this one keeps it.
    expect(allowedVersions("Home YouTube Music Shorts", {}, false).map(version => version.text)).toEqual(["Home YouTube Music Shorts"]);
    expect(allowedVersions("Home YouTube Music Shorts", {}).map(version => version.text)).toEqual(["Home Shorts"]);

    // Data check for every collapsed row: each placeholder once, no empty option (the collapsed menu has no optional entry), no repeated option, nothing left unfilled.
    const problems: string[] = [];
    for (const row of rows) {
        const alternatives = (row["Alternatives"] ?? {}) as { [placeholder: string]: string[] };
        for (const placeholder of Object.keys(alternatives)) {
            const options = alternatives[placeholder];
            if (row["Expected Text"].split("{" + placeholder + "}").length - 1 !== 1) problems.push(row["Language"] + ": {" + placeholder + "} must appear once");
            if (options.some(option => option.trim() === "")) problems.push(row["Language"] + ": empty option in " + placeholder);
            if (new Set(options).size !== options.length) problems.push(row["Language"] + ": repeated option in " + placeholder);
        }
        const texts = allowedVersions(row["Expected Text"], alternatives, false).map(version => version.text);
        if (texts.some(text => text.includes("{") || text.includes("}"))) problems.push(row["Language"] + ": a placeholder was not filled");
        if (new Set(texts).size !== texts.length) problems.push(row["Language"] + ": two versions give the same text");
    }
    expect(problems).toEqual([]);
});

test("H5 texts that are NOT allowed fail: new wording, another entry, a changed word, a cut menu", async () => {
    const start = "Tuis Kortvideo's Intekeninge Myne Geskiedenis Musiek Flieks en TV";
    const end = "YouTube Kids Aangeegeskiedenis";

    // [why it must be rejected, the text]
    const mustBeRejected: [string, string][] = [
        ["a new promo wording",                       `${start} Regstreeks Probeer Premium vir $1 ${end}`],
        ["another entry in the slot",                 `${start} Gaming YouTube Premium ${end}`],
        ["both slot words",                           `${start} Regstreeks Ophef YouTube Premium ${end}`],
        ["a changed word elsewhere",                  `${start.replace("Tuis", "Home")} Regstreeks YouTube Premium ${end}`],
        ["a cut menu (Eesti, run #40)",               "Tuis Kortvideo's Intekeninge Myne Geskiedenis"],
        ["the slot word in the wrong place",          `${start} YouTube Premium Regstreeks ${end}`],
    ];
    for (const [why, pageText] of mustBeRejected) {
        expect(isAllowed("Afrikaans", pageText), "should be rejected: " + why).toBe(false);
    }
});

test("H6 data check: every language has its placeholders once, no empty group, no duplicate texts", async () => {
    const problems: string[] = [];

    for (const row of sideMenuRows) {
        const language = row["Language"];
        const alternatives = row["Alternatives"] as { [placeholder: string]: string[] };
        for (const placeholder of Object.keys(alternatives)) {
            // a placeholder belongs to the usual text or to the new layout text (H7 and H10 check the new one); it has to be in one of them
            const count = row["Expected Text"].split("{" + placeholder + "}").length - 1;
            const countNew = (row["Expected Text New Layout"] ?? "").split("{" + placeholder + "}").length - 1;
            if (count > 1) problems.push(language + ": {" + placeholder + "} appears " + count + " times in the base text");
            if (count + countNew === 0) problems.push(language + ": {" + placeholder + "} is in neither text");
            if (alternatives[placeholder].length === 0) problems.push(language + ": no options for " + placeholder);
        }
        for (const placeholder of Object.keys(alternativesUsedBy(row["Expected Text"], alternatives))) {
            if (row["Expected Text"].split("{" + placeholder + "}").length - 1 !== 1) problems.push(language + ": {" + placeholder + "} must appear once");
        }
        const texts = allowedTexts(language);
        if (new Set(texts).size !== texts.length) problems.push(language + ": two versions give the same text");
        if (texts.some(text => text.includes("{") || text.includes("}"))) problems.push(language + ": a placeholder was not filled");
    }

    expect(sideMenuRows.length).toBe(53);
    expect(problems).toEqual([]);
});


/** The allowed texts of the NEW layout of a language (the second side menu YouTube serves, with a "More" group). */
function newLayoutVersions(language: string) {
    const row = sideMenuRows.find((candidate: { [column: string]: string }) => candidate["Language"] === language);
    const base = row["Expected Text New Layout"];
    return allowedVersions(base, alternativesUsedBy(base, row["Alternatives"] ?? {})).map(version => version.text);
}
const isNewLayoutAllowed = (language: string, pageText: string) => newLayoutVersions(language).includes(removeOptionalEntries(pageText));

test("H7 new layout data: every language has its own text with {premium} once, no {slot}, no duplicate versions, different from the usual text", async () => {
    const problems: string[] = [];

    for (const row of sideMenuRows) {
        const language = row["Language"];
        const base = row["Expected Text New Layout"];
        if (typeof base !== "string" || base.trim() === "") {
            problems.push(language + ': "Expected Text New Layout" is missing or empty');
            continue;
        }
        const alternatives = (row["Alternatives"] ?? {}) as { [placeholder: string]: string[] };
        if (base.includes("{slot}")) problems.push(language + ": the new text must not use {slot} (the Live entry is worded in the text itself)");
        if (base.split("{premium}").length - 1 !== 1) problems.push(language + ": {premium} must appear once in the new text");
        for (const placeholder of base.match(/\{\w+\}/g) ?? []) {
            const name = placeholder.slice(1, -1);
            if (!alternatives[name]) problems.push(language + ": " + placeholder + " has no alternatives");
            if (base.split(placeholder).length - 1 !== 1) problems.push(language + ": " + placeholder + " appears more than once");
        }
        const texts = newLayoutVersions(language);
        if (new Set(texts).size !== texts.length) problems.push(language + ": two new-layout versions give the same text");
        if (texts.some(text => text.includes("{") || text.includes("}"))) problems.push(language + ": a placeholder was not filled");
        const usual = allowedTexts(language);
        if (texts.some(text => usual.includes(text))) problems.push(language + ": the new text equals a usual text (the two layouts must differ)");
    }

    expect(sideMenuRows.length).toBe(53);
    expect(problems).toEqual([]);
});

test("H8 new layout compare: its own text is accepted, the usual text and every kind of wrong text are rejected", async () => {
    // CI run #148 (US): the page text after "More" was opened, without the More row itself, with the optional YouTube Music / TV / Labs entries
    const seen = "Home Shorts Subscriptions YouTube Premium YouTube TV YouTube Music YouTube Kids YouTube Labs Movies & TV Music Live Gaming Podcasts Playables Memberships";
    expect(isNewLayoutAllowed("English (US)", seen), "the text seen on CI").toBe(true);
    expect(isNewLayoutAllowed("English (US)", seen.replace(" YouTube TV", "").replace(" YouTube Labs", "")), "optional entries missing").toBe(true);
    expect(isNewLayoutAllowed("English (US)", seen.replace("YouTube Premium", "Try Premium for $0")), "the listed Premium promo").toBe(true);

    const mustBeRejected: [string, string, string][] = [
        ["a changed first word",                "English (US)", seen.replace("Home", "Start")],
        ["an extra entry at the end",           "English (US)", seen + " Extra"],
        ["a missing last entry",                "English (US)", seen.replace(" Memberships", "")],
        ["a missing middle entry",              "English (US)", seen.replace(" Gaming", "")],
        ["a Premium promo that is not listed",  "English (US)", seen.replace("YouTube Premium", "Try Premium for $1")],
        ["the More row read as an entry",       "English (US)", seen.replace("Subscriptions", "Subscriptions More")],
        ["a folded group (only 3 entries)",     "English (US)", "Home Shorts Subscriptions"],
        ["another language's new text",         "English (US)", newLayoutVersions("Deutsch")[0]],
        ["the usual text of the same language", "English (US)", allowedTexts("English (US)")[0]],
    ];
    for (const [why, language, pageText] of mustBeRejected) {
        expect(isNewLayoutAllowed(language, pageText), "should be rejected: " + why).toBe(false);
    }

    // the usual column rejects the new text, for every language (each text accepts only its own menu)
    for (const row of sideMenuRows) {
        const language = row["Language"];
        expect(isAllowed(language, newLayoutVersions(language)[0]), language + ": the usual column must reject the new text").toBe(false);
        expect(isNewLayoutAllowed(language, allowedTexts(language)[0]), language + ": the new column must reject the usual text").toBe(false);
    }
});

test("H9 new layout alternatives: only the placeholders of the chosen text are used, so a text without {slot} is not multiplied", async () => {
    expect(alternativesUsedBy("Home {premium} Kids", { slot: ["Live", "Hype", ""], premium: ["YouTube Premium", "Try Premium"] })).toEqual({ premium: ["YouTube Premium", "Try Premium"] });
    expect(alternativesUsedBy("Home Kids", { slot: ["Live"] })).toEqual({});

    // without the filter allowedVersions would give the same text 3 times
    expect(allowedVersions("Home {premium} Kids", { slot: ["Live", "Hype", ""], premium: ["YouTube Premium", "Try Premium"] }).length).toBe(6);
    expect(allowedVersions("Home {premium} Kids", alternativesUsedBy("Home {premium} Kids", { slot: ["Live", "Hype", ""], premium: ["YouTube Premium", "Try Premium"] })).length).toBe(2);

    // the same two Home wordings as the usual row (run #121); a third one fails
    const az = (home: string) => home + " Shorts Abunəliklər YouTube Premium YouTube Kids Film və TV Musiqi Canlı Oyunlar Oynanıla bilənlər Üzvlüklər";
    expect(newLayoutVersions("Azərbaycan").length, "2 Home wordings x 2 Premium wordings x Charts (none or the word)").toBe(8);
    expect(isNewLayoutAllowed("Azərbaycan", az("Ev")), "old Home wording").toBe(true);
    expect(isNewLayoutAllowed("Azərbaycan", az("Əsas səhifə")), "new Home wording (seen on CI run #148)").toBe(true);
    expect(isNewLayoutAllowed("Azərbaycan", az("Ana səhifə")), "a third Home wording must fail").toBe(false);
});


test("H10 Charts is optional in the new layout (Java nightly #705): both forms are allowed, a wrong place, a doubled or a usual-menu Charts is rejected", async () => {
    // The forms of a language: the new text with {premium} and {home} filled with their first option, and {charts} empty or the word.
    const forms = (language: string) => {
        const row = sideMenuRows.find((candidate: { [column: string]: string }) => candidate["Language"] === language);
        const alternatives = row["Alternatives"] as { [placeholder: string]: string[] };
        const word = alternatives["charts"][1];
        const filled = row["Expected Text New Layout"].replace("{premium}", alternatives["premium"][0]).replace("{home}", (alternatives["home"] ?? [""])[0]);
        const [head, tail] = filled.split("{charts}");
        return { word, head, tail, without: head + tail, with: head + word + tail };
    };

    const problems: string[] = [];
    for (const row of sideMenuRows) {
        const language = row["Language"];
        const alternatives = row["Alternatives"] as { [placeholder: string]: string[] };
        // data: exactly the options ["", word], and {charts} only in the new text (never in the usual one)
        if (JSON.stringify(alternatives["charts"]?.slice(0, 1)) !== '[""]' || alternatives["charts"].length !== 2 || alternatives["charts"][1].trim() === "") {
            problems.push(language + ': charts must be ["", "<word>"]');
            continue;
        }
        if (row["Expected Text"].includes("{charts}")) problems.push(language + ": the usual text must not have {charts}");
        if (row["Expected Text New Layout"].split("{charts}").length - 1 !== 1) problems.push(language + ": {charts} must appear once in the new text");
        if ("charts" in alternativesUsedBy(row["Expected Text"], alternatives)) problems.push(language + ": the usual menu would use the charts option");

        const f = forms(language);
        const mustBeAllowed: [string, string][] = [["without Charts", f.without], ["with Charts", f.with]];
        const mustBeRejected: [string, string][] = [
            ["Charts at the end",            f.without + " " + f.word],
            ["Charts at the start",          f.word + " " + f.without],
            ["Charts twice",                 f.head + f.word + " " + f.word + f.tail],
            ["the usual menu text",          allowedTexts(language)[0]],
        ];
        for (const [why, text] of mustBeAllowed) if (!isNewLayoutAllowed(language, text)) problems.push(language + ": should be allowed: " + why);
        for (const [why, text] of mustBeRejected) if (isNewLayoutAllowed(language, text)) problems.push(language + ": should be rejected: " + why);
        // the usual column still rejects both new forms
        for (const [why, text] of mustBeAllowed) if (isAllowed(language, text)) problems.push(language + ": the usual column accepts the new text " + why);
        // the usual menu is not widened: same number of allowed texts as before (slot x premium x home/you/movies options)
        if (allowedTexts(language).some(text => text.includes(f.word) && !row["Expected Text"].includes(f.word))) problems.push(language + ": the usual texts contain the Charts word");
    }
    expect(problems).toEqual([]);

    // a spelled-out case that does not depend on the helpers above
    const english = "Home Shorts Subscriptions YouTube Premium YouTube Kids Movies & TV Music Live Gaming Podcasts Playables Memberships";
    expect(isNewLayoutAllowed("English (US)", english.replace("Live Gaming", "Live Charts Gaming")), "Charts after Live").toBe(true);
    expect(isNewLayoutAllowed("English (US)", english), "no Charts").toBe(true);
    expect(isNewLayoutAllowed("English (US)", english.replace("Live Gaming", "Charts Live Gaming")), "Charts before Live").toBe(false);
    expect(isNewLayoutAllowed("English (US)", english.replace("Live Gaming", "Live Gaming Charts")), "Charts after Gaming").toBe(false);
    expect(isNewLayoutAllowed("English (US)", english.replace("Live Gaming", "Live Charts Charts Gaming")), "Charts twice").toBe(false);
    expect(allowedTexts("English (US)").length, "the usual menu keeps its 3 x 2 texts").toBe(6);
});


// ----- the collapsed menu has two texts too: the usual one and the icon-only one (D38)
const collapsedRows = readJson("expectedSideMenuCollapsed.json");
const COLLAPSED_NEW = "Expected Text New Layout";

/** The allowed texts of a language for one column of expectedSideMenuCollapsed.json (only the placeholders that stand in that text). */
function collapsedTexts(language: string, column: string): string[] {
    const row = collapsedRows.find((candidate: { [column: string]: string }) => candidate["Language"] === language);
    const base = row[column];
    return allowedVersions(base, alternativesUsedBy(base, row["Alternatives"] ?? {}), false).map(version => version.text);
}
const isCollapsedAllowed = (language: string, column: string, pageText: string) => collapsedTexts(language, column).includes(normalizeForCompare(pageText));

test("H11 icon-only collapsed menu (from the Java twin): each text accepts only its own menu, a wrong word, a missing or an extra entry and another language fail", async () => {
    const problems: string[] = [];

    for (const row of collapsedRows) {
        const language = row["Language"];
        const base = row[COLLAPSED_NEW];
        if (typeof base !== "string" || base.trim() === "") {
            problems.push(language + ': "' + COLLAPSED_NEW + '" is missing or empty');
            continue;
        }
        const own = collapsedTexts(language, COLLAPSED_NEW);
        const usual = collapsedTexts(language, "Expected Text");
        if (own.some(text => text.includes("{") || text.includes("}"))) problems.push(language + ": a placeholder was not filled");
        if (new Set(own).size !== own.length) problems.push(language + ": two icon-only versions give the same text");
        // its own text is accepted (the first version is the usual wording of the language)
        if (!isCollapsedAllowed(language, COLLAPSED_NEW, own[0])) problems.push(language + ": its own icon-only text is not accepted");
        // each column rejects the other column's text
        if (own.some(text => usual.includes(text))) problems.push(language + ": the icon-only and the usual text share a version");
        if (isCollapsedAllowed(language, COLLAPSED_NEW, usual[0])) problems.push(language + ": the icon-only column accepts the usual text");
        if (isCollapsedAllowed(language, "Expected Text", own[0])) problems.push(language + ": the usual column accepts the icon-only text");
    }
    expect(collapsedRows.length).toBe(53);
    expect(problems).toEqual([]);

    // negatives, spelled out for English (US): "Home Shorts Subscriptions More"
    const english = "Home Shorts Subscriptions More";
    expect(isCollapsedAllowed("English (US)", COLLAPSED_NEW, english), "its own text").toBe(true);
    expect(isCollapsedAllowed("English (US)", "Expected Text", "Home Shorts Subscriptions You"), "the usual text, usual column").toBe(true);
    expect(isCollapsedAllowed("English (US)", COLLAPSED_NEW, "Home Shorts Subscriptions You"), "the usual text, icon-only column").toBe(false);
    expect(isCollapsedAllowed("English (US)", "Expected Text", english), "the icon-only text, usual column").toBe(false);
    expect(isCollapsedAllowed("English (US)", COLLAPSED_NEW, "Home Shorts Subscriptions Less"), "a wrong word").toBe(false);
    expect(isCollapsedAllowed("English (US)", COLLAPSED_NEW, "Home Shorts More"), "a missing entry").toBe(false);
    expect(isCollapsedAllowed("English (US)", COLLAPSED_NEW, "Home Shorts Subscriptions More Extra"), "an extra entry").toBe(false);
    expect(isCollapsedAllowed("English (US)", COLLAPSED_NEW, "Shorts Home Subscriptions More"), "the same words in another order").toBe(false);
    expect(isCollapsedAllowed("English (US)", COLLAPSED_NEW, collapsedTexts("Deutsch", COLLAPSED_NEW)[0]), "another language's menu").toBe(false);
    expect(isCollapsedAllowed("Deutsch", COLLAPSED_NEW, english), "the English menu for Deutsch").toBe(false);

    // the Home wording of Azərbaycan keeps its two options, a third one fails; Svenska has no {you} here (its Du / Ditt YouTube belong to the usual text)
    const az = (home: string) => home + " Shorts Abunəliklər Ardı";
    expect(isCollapsedAllowed("Azərbaycan", COLLAPSED_NEW, az("Ev")), "az old wording").toBe(true);
    expect(isCollapsedAllowed("Azərbaycan", COLLAPSED_NEW, az("Əsas səhifə")), "az new wording").toBe(true);
    expect(isCollapsedAllowed("Azərbaycan", COLLAPSED_NEW, az("Ana səhifə")), "az a third wording must fail").toBe(false);
    expect(collapsedTexts("Svenska", COLLAPSED_NEW), "no {you} in the icon-only text").toEqual(["Hem Shorts Prenumerationer Mer"]);
    expect(isCollapsedAllowed("Svenska", COLLAPSED_NEW, "Hem Shorts Prenumerationer Du"), "the usual word for You").toBe(false);
});


// ================================================================ W: whole-test retry

test("W1 whole-test retry: a test that fails on its first run is run again from the start (shows as flaky)", async ({}, testInfo) => {
    console.log("WHOLE-TEST RETRY | attempt number " + testInfo.retry + (testInfo.retry === 0 ? " (fails on purpose)" : " (the retry)"));
    expect(testInfo.retry, "fails on purpose on the first run, the retry has to pass").toBeGreaterThan(0);
});


// ================================================================ D: the data files (the expected data is looked up by language name)

const TEXT_FILES = [
    "expectedSideMenuExpanded.json",
    "expectedSideMenuCollapsed.json",
    "expectedSearchFilter.json",
];

test("D1 every language of languages.json has exactly one row in every expected-text file, with nothing extra", async () => {
    const languages = readJson("languages.json");
    const names: string[] = languages.map((row: { [column: string]: string }) => row["Language"]);
    expect(names.length).toBe(53);
    expect(new Set(names).size, "languages.json has a language twice").toBe(names.length);

    for (const fileName of TEXT_FILES) {
        const rows = readJsonByName(fileName);       // throws if a language is in the file twice
        for (const name of names) {
            expect(() => rows.get(name), name + " in " + fileName).not.toThrow();
        }
        expect(readJson(fileName).length, fileName + " has a language that is not in languages.json").toBe(names.length);
    }
});

test("D2 languages.json: every row is complete and the detection skip list is the 2 known languages", async () => {
    const languages = readJson("languages.json");
    for (const row of languages) {
        expect(Object.keys(row).sort(), row["Language"]).toEqual(["Detection Skipped", "Expected Attribute", "Expected Language", "Language"]);
        expect(row["Expected Language"].trim(), row["Language"] + " has no expected language").not.toBe("");
        expect(row["Expected Attribute"].trim(), row["Language"] + " has no expected lang attribute").not.toBe("");
        expect(typeof row["Detection Skipped"], row["Language"]).toBe("boolean");
    }
    expect(languages.filter((row: { [column: string]: unknown }) => row["Detection Skipped"]).map((row: { [column: string]: unknown }) => row["Language"]))
        .toEqual(["Afrikaans", "Bahasa Indonesia"]);
});

test("D8 icon-only collapsed words: the detector agrees with languages.json for every language except the 2 skipped ones; the skip is only for those", async () => {
    const languages = readJson("languages.json");
    const wordsOf = (language: string) => collapsedTexts(language, COLLAPSED_NEW)[0];       // the usual wording of the icon-only text (4 words)
    const disagree: string[] = [];

    startCollecting();
    for (const row of languages) {
        const before = pendingCount();
        checkDetectedLanguage(row["Language"], wordsOf(row["Language"]), row["Expected Language"], "collapsed side menu", false);     // false: nothing skipped, to see the raw result
        if (pendingCount() > before) disagree.push(row["Language"]);
        discardPendingChecks();
    }
    // only the two languages that languages.json skips are wrong, so no new entry is needed for the icon-only menu (the Java twin needed more)
    expect(disagree.sort()).toEqual(["Afrikaans", "Bahasa Indonesia"]);

    // a language that is not skipped keeps its check: a wrong expected language fails for Deutsch, and the skip flag (only set for the 2) is what hides it
    const before = pendingCount();
    checkDetectedLanguage("Deutsch", wordsOf("Deutsch"), "French", "collapsed side menu", false);
    expect(pendingCount(), "Deutsch is checked").toBeGreaterThan(before);
    discardPendingChecks();
    checkDetectedLanguage("Afrikaans", wordsOf("Afrikaans"), "Afrikaans", "collapsed side menu", true);
    expect(pendingCount(), "a skipped language is not checked").toBe(0);
    stopCollecting();
});

test("D9 new expanded layout: the detector agrees with languages.json on the FULL text (with and without Charts) for every language except the 2 skipped ones", async () => {
    const languages = readJson("languages.json");
    const disagree: string[] = [];

    startCollecting();
    for (const row of languages) {
        const data = sideMenuRows.find((candidate: { [column: string]: string }) => candidate["Language"] === row["Language"]);
        const alternatives = data["Alternatives"] as { [placeholder: string]: string[] };
        const filled = data["Expected Text New Layout"].replace("{premium}", alternatives["premium"][0]).replace("{home}", (alternatives["home"] ?? [""])[0]);
        for (const charts of ["", alternatives["charts"][1]]) {
            const text = filled.replace("{charts}", charts).replace(/\s+/g, " ").trim();
            const before = pendingCount();
            checkDetectedLanguage(row["Language"], text, row["Expected Language"], "side menu", false);       // false: nothing skipped, to see the raw result
            if (pendingCount() > before) disagree.push(row["Language"] + (charts === "" ? "" : " (with Charts)"));
            discardPendingChecks();
        }
    }
    stopCollecting();
    // The same two as for the icon-only words: the detector cannot do Afrikaans and Bahasa Indonesia (skipped in languages.json). The 3-entry text of
    // the old read is NOT used any more in the new layout (B-29); the full text has no other miss.
    expect([...new Set(disagree.map(name => name.replace(" (with Charts)", "")))].sort()).toEqual(["Afrikaans", "Bahasa Indonesia"]);
});

test("D3 a name that has no row, or two rows, stops with an error that names the file", async () => {
    expect(() => readJsonByName("languages.json", "Language").get("Klingon")).toThrow("No row for Klingon in languages.json");
    // "Expected Language" is not a name column (several languages share a value), so indexing by it finds a duplicate
    expect(() => readJsonByName("languages.json", "Expected Language")).toThrow(/Two rows for .* in languages.json/);
});

test("D4 countryCodes.json: every location name once, a code for all but the United States", async () => {
    const rows = readJson("countryCodes.json");
    expect(rows.length).toBe(111);
    readJsonByName("countryCodes.json", "Country Name");         // throws if a location is in the file twice
    for (const row of rows) {
        expect(row["Country Name"].trim(), "a location name is empty").not.toBe("");
        if (row["Country Name"] !== "United States") {
            expect(row["Country Code"].trim(), row["Country Name"] + " has no code").not.toBe("");
        }
    }
});

test("D5 the country tests are named after the first and last country of their half (names are written in the spec)", async () => {
    const names: string[] = readJson("countryCodes.json").map((row: { [column: string]: string }) => row["Country Name"]);
    const middle = Math.ceil(names.length / 2);
    const spec = fs.readFileSync("tests/YtMasterSafeActions.spec.ts", "utf8");
    const expected = [
        "verifyingCountryCodeOnLogo_" + names[0] + "_to_" + names[middle - 1],
        "verifyingCountryCodeOnLogo_" + names[middle] + "_to_" + names[names.length - 1],
    ];
    for (const name of expected) {
        expect(spec, "the spec has no country test named " + name + " (the data file or the middle of the list changed: rename the test)").toContain('test("' + name.replace(/ /g, "") + '"');
    }
});

test("D7 locationRange: the whole list when the count is the list size, a sample from the start of EACH half when it is small", async () => {
    const names: string[] = readJson("countryCodes.json").map((row: { [column: string]: string }) => row["Country Name"]);
    const total = names.length;
    expect(total).toBe(111);

    // Full run: exactly the two halves the test names promise (Algeria to Liechtenstein, Lithuania to Zimbabwe).
    const [firstStart, firstEnd] = locationRange("first", total, total);
    const [secondStart, secondEnd] = locationRange("second", total, total);
    expect([firstStart, firstEnd, secondStart, secondEnd]).toEqual([0, 56, 56, 111]);
    expect([names[firstStart], names[firstEnd - 1], names[secondStart], names[secondEnd - 1]]).toEqual(["Algeria", "Liechtenstein", "Lithuania", "Zimbabwe"]);

    // Push run (10): 5 rows from the start of each half. The second sample starts at Lithuania, not at row 5 (that was the bug of run #123).
    expect(locationRange("first", 10, total)).toEqual([0, 5]);
    expect(locationRange("second", 10, total)).toEqual([56, 61]);
    expect(names[56]).toBe("Lithuania");

    // Odd count: the first half gets the extra one. Count 1: the second half is empty (the test skips with a reason).
    expect(locationRange("first", 7, total)).toEqual([0, 4]);
    expect(locationRange("second", 7, total)).toEqual([56, 59]);
    expect(locationRange("first", 1, total)).toEqual([0, 1]);
    const [emptyStart, emptyEnd] = locationRange("second", 1, total);
    expect(emptyStart >= emptyEnd).toBe(true);

    // A count above the list size never goes past the list.
    expect(locationRange("second", 500, total)[1]).toBe(total);
});

test("D6 a count that is not a number, or below 1 while run-for-all is off, stops with an error that names the key", async () => {
    const keys = ["IS_CRON", "runForAllLanguages", "languageCount", "runForAllLocations", "locationCount"];
    const saved = keys.map(key => process.env[key]);
    try {
        process.env.IS_CRON = "false";
        process.env.runForAllLanguages = "false";
        process.env.runForAllLocations = "false";

        process.env.locationCount = "abc";
        expect(() => locationCountToRun(111), "a typo must not become a count").toThrow('"locationCount" must be a number but is "abc"');
        process.env.languageCount = "0";
        expect(() => languageCountToRun(53), "0 would check nothing").toThrow('"languageCount" must be 1 or more');

        process.env.locationCount = "1";
        process.env.languageCount = "3";
        expect(locationCountToRun(111)).toBe(1);
        expect(languageCountToRun(53)).toBe(3);

        process.env.runForAllLocations = "true";
        process.env.locationCount = "0";
        expect(locationCountToRun(111), "the count is ignored when run-for-all is on").toBe(111);
    } finally {
        keys.forEach((key, i) => {
            if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i];
        });
    }
});

test("D10 a count above the number of rows, while run-for-all is off, stops with an error that gives both numbers", async () => {
    const keys = ["IS_CRON", "runForAllLanguages", "languageCount", "runForAllLocations", "locationCount", "runForAllLanguagesCI", "languageCountCI"];
    const saved = keys.map(key => process.env[key]);
    try {
        process.env.IS_CRON = "false";
        process.env.runForAllLanguages = "false";
        process.env.runForAllLocations = "false";

        process.env.locationCount = "200";
        expect(() => locationCountToRun(111)).toThrow('"locationCount" is 200 but there are only 111 rows');
        process.env.languageCount = "54";
        expect(() => languageCountToRun(53)).toThrow('"languageCount" is 54 but there are only 53 rows');

        // exactly the number of rows is fine, and so is a count above it while run-for-all is on (the count is ignored then)
        process.env.locationCount = "111";
        process.env.languageCount = "53";
        expect(locationCountToRun(111)).toBe(111);
        expect(languageCountToRun(53)).toBe(53);
        process.env.runForAllLocations = "true";
        process.env.locationCount = "200";
        expect(locationCountToRun(111)).toBe(111);

        // a scheduled run reads the CI keys: the message names the CI key
        process.env.IS_CRON = "true";
        process.env.runForAllLanguagesCI = "false";
        process.env.languageCountCI = "99";
        expect(() => languageCountToRun(53)).toThrow('"languageCountCI" is 99 but there are only 53 rows');
    } finally {
        keys.forEach((key, i) => {
            if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i];
        });
    }
});


// ---------------------------------------------------------------- S: screenshot evidence

/** The attachment with this name of the running test (the body is the picture or the text note). */
const attachment = (testInfo: TestInfo, name: string) => testInfo.attachments.find(item => item.name === name);

test("S1 evidence: a passing item attaches no screenshot", async ({ page }, testInfo) => {
    await page.setContent("<title>BEFORE</title><h1>checked state</h1>");
    const guard = new LoopGuard(page);

    await runLoop(guard, ["Deutsch"], async item => {
        softCheck("same", "same", "never fails");
        await guard.keepShotIfChecksFailed(item);
    });

    expectNoFailures();
    expect(testInfo.attachments.length, "nothing failed, so nothing is attached").toBe(0);
});

test("S2 evidence: a failed check keeps the page as it was CHECKED, not as it is after the next step", async ({ page }, testInfo) => {
    await page.setContent("<title>BEFORE</title><h1>checked state</h1>");
    const guard = new LoopGuard(page);

    await runLoop(guard, ["Deutsch"], async item => {
        softCheck("wrong", "right", "check fails on purpose");
        await guard.keepShotIfChecksFailed(item);
        await page.evaluate(() => { document.title = "AFTER the next step"; });     // the loop goes on and changes the page
    });

    expect(takeExpectedFailures().length, "the failed check is still reported").toBe(1);
    const picture = attachment(testInfo, "s01_Deutsch_check-failed_a1");
    expect(picture?.contentType).toBe("image/jpeg");
    expect(picture?.body?.length ?? 0).toBeGreaterThan(100);
    const note = String(attachment(testInfo, "s01_Deutsch_check-failed_a1_note")?.body);
    expect(note).toContain("title=BEFORE");
    expect(note).not.toContain("AFTER");
});

test("S3 evidence: an error keeps the page BEFORE the recovery changes it, and the held shot of a dropped attempt is not attached", async ({ page }, testInfo) => {
    await page.setContent("<title>BEFORE</title><h1>failure state</h1>");
    const guard = new LoopGuard(page);

    await runLoop(guard, ["Deutsch"], async (item, attempt) => {
        if (attempt === 1) {
            await guard.holdShot();
            throw new Error("element not found on purpose");
        }
        await guard.keepShotIfChecksFailed(item);       // second try: no failed check, nothing to attach
    }, async () => { await page.evaluate(() => { document.title = "AFTER recovery"; }); });

    expectNoFailures();                                  // passed on the retry
    const note = String(attachment(testInfo, "s01_Deutsch_failed-before-recovery_a1_note")?.body);
    expect(note).toContain("title=BEFORE");
    expect(testInfo.attachments.length, "only the failure picture and its note").toBe(2);
});

test("S4 evidence: names are safe, the limit holds and a closed page never breaks anything", async ({ page }, testInfo) => {
    expect(cleanName('Français (Canada) / 日本語: "x"')).toBe("Français-Canada-日本語-x");
    expect(cleanName("???")).toBe("item");

    await page.setContent("<title>limit</title>");
    for (let i = 0; i < 17; i++) {
        await attachShot(page, "check-failed", "Deutsch", 1);
    }
    const pictures = () => testInfo.attachments.filter(item => item.contentType === "image/jpeg").length;
    expect(pictures(), "the limit is 15 pictures per test").toBe(15);
    expect(logged("Screenshot limit reached")).toBe(true);

    await page.close();
    await attachShot(page, "check-failed", "Deutsch", 1);   // must not throw
    expect(pictures()).toBe(15);
});

test("P11 expand side menu: a menu that opens is fine; a button that never opens it is a clear error", async ({ page }) => {
    const landing = new YtLandingPage(page);
    // one visible entry is always there, so the helper does not wait its 5 s for entries to appear
    const entry = '<ytd-guide-entry-renderer class="style-scope ytd-guide-section-renderer" style="display:block;height:20px">Home</ytd-guide-entry-renderer>';
    const button = (toggles: boolean) => '<div id="guide-button" style="display:block;width:40px;height:20px"><button id="b" aria-pressed="false" style="width:40px;height:20px">menu</button></div>' +
      '<ytd-topbar-logo-renderer id="logo">logo</ytd-topbar-logo-renderer>' + entry +
      (toggles ? '<script>document.getElementById("guide-button").addEventListener("click", () => document.getElementById("b").setAttribute("aria-pressed", "true"));</script>' : "");

    await page.setContent(button(true));
    await landing.expandSideMenuIfCollapsed();                 // must not throw
    expect(await page.locator("#b").getAttribute("aria-pressed")).toBe("true");

    await page.setContent(button(false));
    await expect(landing.expandSideMenuIfCollapsed()).rejects.toThrow("Side menu did not expand after 2 clicks");
});
