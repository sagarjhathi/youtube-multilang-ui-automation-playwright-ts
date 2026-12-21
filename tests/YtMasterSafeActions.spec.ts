import { test } from "@playwright/test";
import GenericUtility from "../utils/GenericUtility";
import { languageCountToRun, locationCountToRun, locationRange } from "../utils/RunSize";
import YtLandingPage from "../pages/YtLandingPage";
import { readJson, readJsonByName, LanguageRow, SideMenuRow, SearchFilterRow, CountryRow } from "../utils/ReadJSON";
import { LoopGuard } from "../utils/LoopGuard";
import { canary } from "../utils/Canary";
import { softCheck } from "../utils/SoftChecks";
import {
    checkDetectedLanguage, checkLanguageAttribute, normalizeForCompare,
    allowedVersions, alternativesUsedBy, removeOptionalEntries, logComparison,
} from "../utils/LanguageChecks";

// Retries: a failing language / location is retried on its own inside the loop (see LoopGuard), and a test that still
// fails is run once more in a fresh browser. The second one is set in playwright.config.ts (off in a canary run).


// ------------------------------------------------------------ test data

// languages.json is the one list of languages the loops go through: the language eld has to detect, the <html lang> value and whether
// detection is skipped (eld cannot detect those). The expected texts of a language are looked up by its name, so the order of their rows does not matter.
const languages = readJson<LanguageRow>("languages.json");
const expectedSideMenus = readJsonByName<SideMenuRow>("expectedSideMenuExpanded.json");
const expectedCollapsedMenus = readJsonByName<SideMenuRow>("expectedSideMenuCollapsed.json");
const expectedSearchFilters = readJsonByName<SearchFilterRow>("expectedSearchFilter.json");
const expectedCountries = readJsonByName<CountryRow>("countryCodes.json", "Country Name");     // the country code of a location is found by the location's name


// ------------------------------------------------------------ expanded side menu

// retries: 0 for this test (decision D33, 2026-12-05, owner). Why, in short:
//  - Playwright retries ANY failed test the same way: a failed soft assertion (a wording mismatch) counts as a failure, like a crash does.
//  - A wording mismatch is YouTube's live text differing from the data file. A fresh browser sees the same live text, so the second run
//    cannot pass, and it only costs time (run #121: 303 s and 252 s for these two tests, Azərbaycan "Ev" -> "Əsas səhifə", Svenska "Ditt YouTube" -> "Du").
//  - LoopGuard already retries each language once inside the loop, so a one-off glitch is covered before the test ends.
//  - Cost of this choice: a failure OUTSIDE the loop (opening the page, the first language list) is no longer retried for this test.
//    If that starts to happen, move the test back to the global retries (see docs/DECISIONS.md D33 and README "Retries").
//  - Playwright cannot retry only 'non-assertion' failures (the retry count is fixed before the run starts), so the choice is per test.
//  - The describe has no title on purpose: the test names stay unchanged (the CI coverage check and the reports read them).
test.describe(() => {
    test.describe.configure({ retries: 0 });

    test("verifyingSideMenuText_Expanded", async ({ page }) => {
        const landingPage = new YtLandingPage(page);

        await landingPage.openLandingPage();
        await landingPage.openLanguageList();

        const languageCount = languageCountToRun(languages.length);

        const guard = new LoopGuard(page);
        for (let i = 0; i < languageCount && !guard.shouldStop(); i++) {
            const language = languages[i]["Language"];
            try {
                console.log(language + "  row " + i);

                await landingPage.pickLanguage(language);
                await landingPage.expandSideMenuIfCollapsed();
                // YouTube serves one of two expanded menus per browser session: the usual one, or the new one that folds most entries behind a
                // "More" row. Each has its own expected text and accepts only its own menu (a wrong text still fails in either one).
                const newLayout = await landingPage.isNewSideMenuLayout();
                console.log("Side menu layout | " + language + " | " + (newLayout ? "new" : "usual"));

                // YouTube changes this menu in known ways (the "Alternatives" of the data file): the page text has to equal one of the allowed versions
                const expectedRow = expectedSideMenus.get(language);
                const baseColumn = newLayout ? "Expected Text New Layout" : "Expected Text";
                const baseText = expectedRow[baseColumn];
                if (!baseText || baseText.trim() === "") {
                    throw new Error('No "' + baseColumn + '" for ' + language + " in expectedSideMenuExpanded.json");
                }
                // the new text has no {slot}, so only the placeholders that stand in the chosen text are used
                const versions = allowedVersions(canary(baseText, i, 0), alternativesUsedBy(baseText, expectedRow["Alternatives"] ?? {}));
                // Whitespace: removeOptionalEntries also squeezes every run of whitespace, new lines included, into one space.
                // The collapsed and search filter tests use normalizeForCompare, which keeps new lines, so they are stricter about layout.
                const actual = removeOptionalEntries(newLayout ? await landingPage.readNewLayoutSideMenu() : await landingPage.readExpandedSideMenu());
                const matched = versions.find(version => version.text === actual);
                const expected = matched ? actual : versions[0].text;      // nothing matches: the failure shows the difference to the usual version
                logComparison("Side menu", language, actual, expected, " | version: " + (matched ? matched.description : "none of the " + versions.length + " matches"));
                if (!matched) {
                    guard.countForSummary("unknown version");
                } else if (newLayout) {
                    guard.countForSummary("new layout");
                    if (matched !== versions[0]) {
                        guard.countForSummary("other version");
                    }
                } else if (matched === versions[0]) {
                    guard.countForSummary("usual version");
                } else {
                    guard.countForSummary("other version");
                }

                // soft assertion: a mismatch is reported at the end, the loop keeps going
                softCheck(actual, expected, 'Side menu text is wrong after switching to "' + language + '"');

                await guard.keepShotIfChecksFailed(language);
                guard.itemPassed(language);
                await guard.prepareNext(language, () => landingPage.openLanguageList(), () => landingPage.reopenLanguageList());
            } catch (e) {
                if (await guard.retryAfterFailure(language, e, () => landingPage.reopenLanguageList())) {
                    i--;    // run the same language again
                }
            }
        }

        guard.logSummary(languageCount);
    });
});


test("verifyingSideMenuLanguage_Expanded", async ({ page }) => {
    const landingPage = new YtLandingPage(page);
    const genericUtility = new GenericUtility(page);

    await landingPage.openLandingPage();
    await landingPage.openLanguageList();

    const languageCount = languageCountToRun(languages.length);

    const guard = new LoopGuard(page);
    for (let i = 0; i < languageCount && !guard.shouldStop(); i++) {
        const language = languages[i]["Language"];
        try {
            console.log(language + "  row " + i);

            await landingPage.pickLanguage(language);
            await landingPage.expandSideMenuIfCollapsed();

            // In the new layout the usual read returns only Home, Shorts and Subscriptions: 3 short words that the detector misreads for
            // Dansk, Nederlands and Български (CI runs #145 and #152). So the new layout is read in full, like in the text test (B-29).
            const newLayout = await landingPage.isNewSideMenuLayout();
            console.log("Side menu layout | " + language + " | " + (newLayout ? "new" : "usual"));
            if (newLayout) {
                guard.countForSummary("new layout");
            }
            const sideMenuText = newLayout ? await landingPage.readNewLayoutSideMenu() : await landingPage.readExpandedSideMenu();

            checkDetectedLanguage(language, sideMenuText, canary(languages[i]["Expected Language"], i, 1), "side menu", languages[i]["Detection Skipped"]);
            if (languages[i]["Detection Skipped"]) {
                guard.countForSummary("detection skipped");
            }
            checkLanguageAttribute(language, await genericUtility.readHtmlLang(), canary(languages[i]["Expected Attribute"], i, 2));

            await guard.keepShotIfChecksFailed(language);
            guard.itemPassed(language);
            await guard.prepareNext(language, () => landingPage.openLanguageList(), () => landingPage.reopenLanguageList());
        } catch (e) {
            if (await guard.retryAfterFailure(language, e, () => landingPage.reopenLanguageList())) {
                i--;
            }
        }
    }

    guard.logSummary(languageCount);
});


// ------------------------------------------------------------ collapsed side menu

// Both collapsed tests collapse the menu once, before the loop. Unlike the expanded tests (which call expandSideMenuIfCollapsed after
// every language switch), nothing collapses it again after pickLanguage: the menu is assumed to stay collapsed through a language switch.
// If it did not, the read of the collapsed entries would fail and LoopGuard would run reopenCollapsedLanguageList, which collapses it.
// retries: 0 for this test (decision D33, 2026-12-05, owner). Why, in short:
//  - Playwright retries ANY failed test the same way: a failed soft assertion (a wording mismatch) counts as a failure, like a crash does.
//  - A wording mismatch is YouTube's live text differing from the data file. A fresh browser sees the same live text, so the second run
//    cannot pass, and it only costs time (run #121: 303 s and 252 s for these two tests, Azərbaycan "Ev" -> "Əsas səhifə", Svenska "Ditt YouTube" -> "Du").
//  - LoopGuard already retries each language once inside the loop, so a one-off glitch is covered before the test ends.
//  - Cost of this choice: a failure OUTSIDE the loop (opening the page, the first language list) is no longer retried for this test.
//    If that starts to happen, move the test back to the global retries (see docs/DECISIONS.md D33 and README "Retries").
//  - Playwright cannot retry only 'non-assertion' failures (the retry count is fixed before the run starts), so the choice is per test.
//  - The describe has no title on purpose: the test names stay unchanged (the CI coverage check and the reports read them).
test.describe(() => {
    test.describe.configure({ retries: 0 });

    // YouTube serves one of two collapsed menus per browser session: the usual one (labels drawn) or the icon-only one (Home, Shorts, Subscriptions,
    // More; the words are only in the aria-label of each entry's link). The page object reads whichever it is and says which; each variant has its
    // own expected text and accepts only its own menu (D38, README "Known issues").
    test("verifyingSideMenuText_Collapsed", async ({ page }) => {
        const landingPage = new YtLandingPage(page);

        await landingPage.openLandingPage();
        await landingPage.collapseSideMenuIfExpanded();
        await landingPage.openLanguageList();

        const languageCount = languageCountToRun(languages.length);

        const guard = new LoopGuard(page);
        for (let i = 0; i < languageCount && !guard.shouldStop(); i++) {
            const language = languages[i]["Language"];
            try {
                console.log(language + "  row " + i);

                await landingPage.pickLanguage(language);

                const { text: actualText, variant } = await landingPage.readCollapsedSideMenu();
                const iconOnly = variant === "icon-only";
                console.log("Collapsed menu variant | " + language + " | " + variant);
                // Most rows have one expected text. A row with "Alternatives" (same idea as the expanded menu) has a few allowed versions.
                const expectedRow = expectedCollapsedMenus.get(language);
                const baseColumn = iconOnly ? "Expected Text New Layout" : "Expected Text";
                const baseText = expectedRow[baseColumn];
                if (!baseText || baseText.trim() === "") {
                    throw new Error('No "' + baseColumn + '" for ' + language + " in expectedSideMenuCollapsed.json");
                }
                // false: the collapsed text is only trimmed, nothing is stripped from it (the page text is not stripped either).
                // Only the placeholders that stand in the chosen text are used (the icon-only text has no {you}).
                const versions = allowedVersions(canary(baseText, i, 0), alternativesUsedBy(baseText, expectedRow["Alternatives"] ?? {}), false);
                const actual = normalizeForCompare(actualText);
                const matched = versions.find(version => version.text === actual);
                const expected = matched ? actual : versions[0].text;      // nothing matches: the failure shows the difference to the usual version

                logComparison("Collapsed side menu", language, actual, expected, " | version: " + (matched ? (matched.description || (iconOnly ? "icon-only" : "usual")) : "none of the " + versions.length + " matches"));
                // same counts as the expanded test, so the report shows which rows used another wording and which matched nothing
                if (!matched) {
                    guard.countForSummary("unknown version");
                } else if (iconOnly) {
                    guard.countForSummary("icon-only layout");
                    if (matched !== versions[0]) {
                        guard.countForSummary("other version");
                    }
                } else if (matched === versions[0]) {
                    guard.countForSummary("usual version");
                } else {
                    guard.countForSummary("other version");
                }
                softCheck(actual, expected, 'Collapsed side menu text is wrong after switching to "' + language + '"');

                await guard.keepShotIfChecksFailed(language);
                guard.itemPassed(language);
                await guard.prepareNext(language, () => landingPage.openLanguageList(), () => landingPage.reopenCollapsedLanguageList());
            } catch (e) {
                if (await guard.retryAfterFailure(language, e, () => landingPage.reopenCollapsedLanguageList())) {
                    i--;
                }
            }
        }

        guard.logSummary(languageCount);
    });
});


// In the icon-only collapsed menu the text sent to the detector is the four aria-label words (Home, Shorts, Subscriptions, More). Run offline over
// all 53 word sets, the detector disagrees only for Afrikaans and Bahasa Indonesia, which are already skipped (offline test D8).
test("verifyingSideMenuLanguage_Collapsed", async ({ page }) => {
    const landingPage = new YtLandingPage(page);
    const genericUtility = new GenericUtility(page);

    await landingPage.openLandingPage();
    await landingPage.collapseSideMenuIfExpanded();
    await landingPage.openLanguageList();

    const languageCount = languageCountToRun(languages.length);

    const guard = new LoopGuard(page);
    for (let i = 0; i < languageCount && !guard.shouldStop(); i++) {
        const language = languages[i]["Language"];
        try {
            console.log(language + "  row " + i);

            await landingPage.pickLanguage(language);

            const { text: sideMenuText, variant } = await landingPage.readCollapsedSideMenu();
            console.log("Collapsed menu variant | " + language + " | " + variant);
            if (variant === "icon-only") {
                guard.countForSummary("icon-only layout");
            }

            // Known weak spot, left as it is on purpose: the collapsed menu has only 3 or 4 short entries (14 to 46 characters), so this is the
            // least reliable detection. It passed 53 of 53 in run #123, and the exact <html lang> check below still tells every language apart.
            // If it ever fails while the collapsed text and <html lang> are right, add that language to "Detection Skipped" in languages.json.
            // Do not add scoring, extra text or other special handling here: a more complex check would be harder to trust than this one.
            checkDetectedLanguage(language, sideMenuText, canary(languages[i]["Expected Language"], i, 1), "collapsed side menu", languages[i]["Detection Skipped"]);
            if (languages[i]["Detection Skipped"]) {
                guard.countForSummary("detection skipped");
            }
            checkLanguageAttribute(language, await genericUtility.readHtmlLang(), canary(languages[i]["Expected Attribute"], i, 2));

            await guard.keepShotIfChecksFailed(language);
            guard.itemPassed(language);
            await guard.prepareNext(language, () => landingPage.openLanguageList(), () => landingPage.reopenCollapsedLanguageList());
        } catch (e) {
            if (await guard.retryAfterFailure(language, e, () => landingPage.reopenCollapsedLanguageList())) {
                i--;
            }
        }
    }

    guard.logSummary(languageCount);
});


// ------------------------------------------------------------ settings menu options

test("verifyingSettingsMenuLanguage", async ({ page }) => {
    const landingPage = new YtLandingPage(page);
    const genericUtility = new GenericUtility(page);

    await landingPage.openLandingPage();
    await landingPage.openLanguageList();

    const languageCount = languageCountToRun(languages.length);

    const guard = new LoopGuard(page);
    for (let i = 0; i < languageCount && !guard.shouldStop(); i++) {
        const language = canary(languages[i]["Language"], i, 4, "Canary Language");
        try {
            console.log(language + "  row " + i);

            await landingPage.pickLanguage(language);

            const settingsText = await landingPage.readSettingsMenuText();

            checkDetectedLanguage(language, settingsText, canary(languages[i]["Expected Language"], i, 1), "settings menu", languages[i]["Detection Skipped"]);
            if (languages[i]["Detection Skipped"]) {
                guard.countForSummary("detection skipped");
            }
            checkLanguageAttribute(language, await genericUtility.readHtmlLang(), canary(languages[i]["Expected Attribute"], i, 2));

            await guard.keepShotIfChecksFailed(language);
            guard.itemPassed(language);
            await guard.prepareNext(language, () => landingPage.openLanguageList(), () => landingPage.reopenLanguageList());
        } catch (e) {
            if (await guard.retryAfterFailure(language, e, () => landingPage.reopenLanguageList())) {
                i--;
            }
        }
    }

    guard.logSummary(languageCount);
});


// ------------------------------------------------------------ country code next to the logo
// 111 locations in one test took about 12 minutes, so the list is split in two tests that run side by side.
// The tests are named after the first and last country of their half, written out on purpose: the name shows what the test covers
// and changes only when somebody changes it. The fallback test D5 fails if a name no longer matches the data.

// The index i is the position in the location list on the page, so the two tests only differ in where the loop starts and ends
// (first half: 0 to the middle, second half: the middle to the end). With a small count (push run: 10) each test checks the first
// locations of ITS half: the first half starts at row 0, the second half at the real middle (locationRange in utils/RunSize.ts).
// The expected code is found by the name of the location that was picked (countryCodes.json), not by the position.

test("verifyingCountryCodeOnLogo_Algeria_to_Liechtenstein", async ({ page }) => {
    const landingPage = new YtLandingPage(page);

    await landingPage.openLandingPage();
    await landingPage.openLocationList();

    const allLocations = await landingPage.getLocationRows();
    const locationCount = locationCountToRun(allLocations.length);

    // A small count (a push run checks 10) takes its locations from the start of the half, so the run is a sample of this half.
    const [start, end] = locationRange("first", locationCount, allLocations.length);
    console.log("Country codes, first half: locations " + start + " to " + (end - 1) + " (" + locationCount + " locations to check, " + allLocations.length + " on the page)");

    const guard = new LoopGuard(page);
    for (let i = start; i < end && !guard.shouldStop(); i++) {
        let locationName = "location #" + i;     // replaced by the real name once the location is picked
        try {
            locationName = await landingPage.pickLocation(i);

            const detectedCode = await landingPage.readCountryCode();
            const position = i - start;          // 0 for the first location of this test: the canary spoils the first two of each half
            const country = expectedCountries.get(locationName.trim());     // a location that is new on the page has no row: "No row for X in countryCodes.json"
            let expectedCode = canary(country["Country Code"], position, 0);
            expectedCode = canary(expectedCode, position, 1, "");
            console.log(locationName + "  row " + i + "  detected code: " + detectedCode + "  expected code: " + expectedCode);

            // only the United States has no code next to the logo, an empty expected code anywhere else is a data mistake
            if (expectedCode.trim() === "") {
                softCheck(country["Country Name"], "United States", 'Expected country code is empty for "' + locationName + '", only "United States" has none');
                guard.countForSummary("no code expected");
            }

            softCheck(detectedCode.trim(), expectedCode.trim(), 'Country code is wrong after choosing location "' + locationName + '"');

            await guard.keepShotIfChecksFailed(locationName);
            guard.itemPassed(locationName);
            await guard.prepareNext(locationName, () => landingPage.openLocationList(), () => landingPage.reopenLocationList());
        } catch (e) {
            if (await guard.retryAfterFailure(locationName, e, () => landingPage.reopenLocationList())) {
                i--;
            }
        }
    }

    guard.logSummary(end - start);
});


test("verifyingCountryCodeOnLogo_Lithuania_to_Zimbabwe", async ({ page }) => {
    const landingPage = new YtLandingPage(page);

    await landingPage.openLandingPage();
    await landingPage.openLocationList();

    const allLocations = await landingPage.getLocationRows();
    const locationCount = locationCountToRun(allLocations.length);

    // The second half starts at the real middle of the list, not right after the first half's sample, so it really tests the second half.
    const [start, end] = locationRange("second", locationCount, allLocations.length);
    console.log("Country codes, second half: locations " + start + " to " + (end - 1) + " (" + locationCount + " locations to check, " + allLocations.length + " on the page)");
    // With a very small count a half can be empty (count 1: the second half has no location). A skip with a reason is honest; a pass with 0 checks is not.
    // The hub's problem box lists a skipped test as not passed, which is intended.
    test.skip(start >= end, "Country codes, second half: no locations (" + locationCount + " to check)");

    const guard = new LoopGuard(page);
    for (let i = start; i < end && !guard.shouldStop(); i++) {
        let locationName = "location #" + i;     // replaced by the real name once the location is picked
        try {
            locationName = await landingPage.pickLocation(i);

            const detectedCode = await landingPage.readCountryCode();
            const position = i - start;          // 0 for the first location of this test: the canary spoils the first two of each half
            const country = expectedCountries.get(locationName.trim());     // a location that is new on the page has no row: "No row for X in countryCodes.json"
            let expectedCode = canary(country["Country Code"], position, 0);
            expectedCode = canary(expectedCode, position, 1, "");
            console.log(locationName + "  row " + i + "  detected code: " + detectedCode + "  expected code: " + expectedCode);

            // only the United States has no code next to the logo, an empty expected code anywhere else is a data mistake
            if (expectedCode.trim() === "") {
                softCheck(country["Country Name"], "United States", 'Expected country code is empty for "' + locationName + '", only "United States" has none');
                guard.countForSummary("no code expected");
            }

            softCheck(detectedCode.trim(), expectedCode.trim(), 'Country code is wrong after choosing location "' + locationName + '"');

            await guard.keepShotIfChecksFailed(locationName);
            guard.itemPassed(locationName);
            await guard.prepareNext(locationName, () => landingPage.openLocationList(), () => landingPage.reopenLocationList());
        } catch (e) {
            if (await guard.retryAfterFailure(locationName, e, () => landingPage.reopenLocationList())) {
                i--;
            }
        }
    }

    guard.logSummary(end - start);
});


// ------------------------------------------------------------ global filter popup on the search results

test("verifyingSearchFilterText", async ({ page }) => {
    const landingPage = new YtLandingPage(page);
    const genericUtility = new GenericUtility(page);

    await landingPage.openLandingPage();
    await landingPage.typeInSearchBox("youtube");
    await genericUtility.clickEnter(landingPage.searchBox);

    const languageCount = languageCountToRun(languages.length);

    const guard = new LoopGuard(page);
    for (let i = 0; i < languageCount && !guard.shouldStop(); i++) {
        const language = languages[i]["Language"];
        try {
            console.log(language + "  row " + i);

            await landingPage.openLanguageList();
            await landingPage.pickLanguage(language);

            await landingPage.openSearchFilter();
            const filterText = await landingPage.readSearchFilterText();
            await guard.holdShot();         // the popup is closed before the checks, so the picture is taken now and attached only if a check fails
            await landingPage.closeSearchFilter();

            const expectedFilterText = canary(expectedSearchFilters.get(language)["Expected Text"], i, 0);
            logComparison("Search filter", language, normalizeForCompare(filterText), normalizeForCompare(expectedFilterText));
            softCheck(normalizeForCompare(filterText), normalizeForCompare(expectedFilterText), 'Search filter text is wrong after switching to "' + language + '"');

            await guard.keepShotIfChecksFailed(language);
            guard.itemPassed(language);
        } catch (e) {
            if (await guard.retryAfterFailure(language, e, () => landingPage.reopenSearchResults())) {
                i--;
            }
        }
    }

    guard.logSummary(languageCount);
});


test("verifyingSearchFilterLanguage", async ({ page }) => {
    const landingPage = new YtLandingPage(page);
    const genericUtility = new GenericUtility(page);

    await landingPage.openLandingPage();
    await landingPage.typeInSearchBox("youtube");
    await genericUtility.clickEnter(landingPage.searchBox);

    const languageCount = languageCountToRun(languages.length);

    const guard = new LoopGuard(page);
    for (let i = 0; i < languageCount && !guard.shouldStop(); i++) {
        const language = languages[i]["Language"];
        try {
            console.log(language + "  row " + i);

            await landingPage.openLanguageList();
            await landingPage.pickLanguage(language);

            await landingPage.openSearchFilter();
            const filterText = await landingPage.readSearchFilterText();
            await guard.holdShot();         // the popup is closed before the checks, so the picture is taken now and attached only if a check fails
            await landingPage.closeSearchFilter();

            checkDetectedLanguage(language, filterText, canary(languages[i]["Expected Language"], i, 1), "search filter", languages[i]["Detection Skipped"]);
            if (languages[i]["Detection Skipped"]) {
                guard.countForSummary("detection skipped");
            }
            checkLanguageAttribute(language, await genericUtility.readHtmlLang(), canary(languages[i]["Expected Attribute"], i, 2));

            await guard.keepShotIfChecksFailed(language);
            guard.itemPassed(language);
        } catch (e) {
            if (await guard.retryAfterFailure(language, e, () => landingPage.reopenSearchResults())) {
                i--;
            }
        }
    }

    guard.logSummary(languageCount);
});
