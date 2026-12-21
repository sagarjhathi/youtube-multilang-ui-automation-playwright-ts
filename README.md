# YouTube Multi-Language UI Validator (Playwright)

[![Playwright tests](https://github.com/sagarjhathi/youtube-multilang-ui-automation-playwright-ts/actions/workflows/playwright.yml/badge.svg)](https://github.com/sagarjhathi/youtube-multilang-ui-automation-playwright-ts/actions/workflows/playwright.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

End-to-end tests that switch the YouTube interface language (and region) again and again, and check that the UI shows the right text for each one. Written with Playwright and TypeScript. It is the Playwright version of a Java and Selenium project that does the same checks.

The tests run against the **live** youtube.com, signed out, in a real browser. Nothing is mocked.

## What is checked

| Test | What it verifies |
|---|---|
| `verifyingSideMenuText_Expanded` | Expanded side-menu text for each language equals one of the allowed versions of the expected text in the data file, for the side menu layout the page shows (the usual menu or the new one with a "More" group); YouTube Music, YouTube TV and YouTube Labs are left out; see "Allowed versions" below |
| `verifyingSideMenuLanguage_Expanded` | The side-menu text is detected as the expected language, and `<html lang>` has the expected value. In the new layout the full menu (after opening "More") is sent to the detector, not only its first 3 entries |
| `verifyingSideMenuText_Collapsed` | Collapsed side-menu text for each language equals the expected text of the form the page shows: `Expected Text` for the usual menu (labels drawn) or `Expected Text New Layout` for the icon-only menu (the words are read from the aria-labels); see "Known issues" |
| `verifyingSideMenuLanguage_Collapsed` | Detected language and `<html lang>` for the collapsed menu (in the icon-only form the aria-label words are sent to the detector) |
| `verifyingSettingsMenuLanguage` | Detected language of the settings menu, and `<html lang>` |
| `verifyingCountryCodeOnLogo_Algeria_to_Liechtenstein` | The country code on the YouTube logo for each region in the first half of the location list, from Algeria to Liechtenstein (the test is named after the first and last country of its half, taken from `countryCodes.json`) |
| `verifyingCountryCodeOnLogo_Lithuania_to_Zimbabwe` | The same for the second half, from Lithuania to Zimbabwe (the two halves run side by side, so the slowest test is about half as long). With a small `locationCount` each test checks the first locations of its own half |
| `verifyingSearchFilterText` | Search-filter popup text on the results page for each language |
| `verifyingSearchFilterLanguage` | Detected language of the filter popup, and `<html lang>` |

The tests named `…Language…` use the `eld` language detector instead of an exact text match; the tests named `…Text…` compare the text exactly.

Text comparisons use **soft assertions**, so one wrong language is reported at the end and the loop keeps going. A language or location that throws an error is retried once on its own (see [Per-item retry](#per-item-retry-loopguard)). The language list is `languages.json`; the expected texts of a language in the other data files are looked up by its name, not by its row.

## Requirements

- Node.js 24
- Windows, macOS or Linux

## Setup

```
npm install
npx playwright install chromium
```

## Running the tests

Run the safe-actions spec, the one used on CI:

```
npx playwright test tests/YtMasterSafeActions.spec.ts
```

Useful variants:

```
npx playwright test tests/YtMasterSafeActions.spec.ts -g "verifyingSearchFilterText$"   # one test by name
npx playwright test --last-failed                                                              # only what failed last time
npx playwright test --workers=1                                                                # one test at a time
npx playwright show-report                                                                     # open the HTML report
```

Notes:
- `npx playwright test` with no file runs every spec in `tests/`: the 9 tests of `YtMasterSafeActions.spec.ts` and the offline `FallbackMechanisms.spec.ts`. Give a file path to run only one.
- A full run of all languages takes a while: locally each long test needed about 20 to 30 minutes (measured in November 2026); on CI each took about 5 to 10 minutes (nightly run #157: 4.6 to 9.5 minutes, read from its report).
- Headless is on by default (`headless: true` in `playwright.config.ts`). Set it to `false` to watch the browser.

### Fallback tests (do the retry mechanisms really work?)

`tests/FallbackMechanisms.spec.ts` makes each safety layer act on purpose, on small fake pages with the same tags as YouTube (no network, no YouTube, about a minute): SafeActions (late element, refresh, DOM-click fallback, the one-line error), LoopGuard (retry, two failures, abort after 5 element or 3 environment failures, reset by a pass, a failing recovery), SoftChecks (a first attempt's failed check is dropped, a finished attempt's is kept), the settings-menu and side-menu recoveries, the stable reads, the allowed side-menu versions (built from the data and checked against the texts seen in CI) and the whole-test retry (W1 shows as flaky on purpose). Run it with `npx playwright test tests/FallbackMechanisms.spec.ts`. CI runs it first, in the `offline-checks` job (see CI below). The canary below does the same job for the real tests on YouTube.

### Canary run (do the tests really fail?)

A passing run only proves something if the checks can fail. With `CANARY=true` one value in every test is spoiled on purpose, so **every test has to fail**; a test that still passes is not checking what it says. It is off by default. Switch it on in one of three ways: set `"CANARY": true` in `configs/runconfig.json` (this also makes the next push or nightly a canary run, so set it back to `false` afterwards), tick **canary** in Actions, "Playwright tests", Run workflow, or locally `CANARY=true npx playwright test tests/YtMasterSafeActions.spec.ts` (PowerShell: `$env:CANARY = "true"`). The environment variable wins over the file, like every key in `runconfig.json`. A canary run publishes its reports to the `canary/` folder of the `gh-pages` branch and leaves the real reports alone, and the whole-test retry is off.

What is spoiled, and the failure each test must show:

| Test | Spoiled on purpose | Expected failure |
|---|---|---|
| Side menu, collapsed menu, search filter | the expected text of row 0 | `... text is wrong after switching to "Afrikaans"` |
| Country code (both halves) | in each half: the code of its first location, and the code of its second location emptied | per half: code wrong for the first location; "Expected country code is empty for <second location>, only United States has none"; code wrong for the second location (Algeria and Argentina in the first half) |
| The 4 detection tests | expected language of row 1, expected `lang` attribute of row 2 | language wrong for Azərbaycan; `<html lang>` wrong for Bahasa Indonesia |
| Settings options (extra) | row 4 asks for a language that does not exist | "Failed at Canary Language (also failed on retry) | DOM click failed after 3 attempts | element=..." |

Each spoiled value is logged as `CANARY | row N | ... spoiled on purpose`.

## Reports

Every run writes two reports:

- **Playwright HTML report**: `playwright-report/`, open with `npm run report`.
- **Allure results**: `allure-results/`. Turn them into a report with:

  ```
  npm run allure:generate     # builds allure-report/
  npm run allure:open         # opens it in the browser
  npm run allure:serve        # or: generate and serve in one step
  ```

  Allure needs Java on the machine (the command line tool is a Java program).

## Project layout

```
tests/
  YtMasterSafeActions.spec.ts   same tests using the SafeActions helper (the maintained one)
  FallbackMechanisms.spec.ts    fault-injection tests: make every retry / fallback run on purpose on fake pages (offline, about a minute)
pages/YtLandingPage.ts          page object: locators and page methods
utils/
  SafeActions.ts                safe click / find element / find elements with waits and retries
  LoopGuard.ts                  retries one failed language or location, keeps the rest of the loop going
  LanguageChecks.ts             text normalising, allowed versions of a text, language and lang attribute checks, assertion messages
  GenericUtility.ts             html lang attribute, Enter key, joining texts
  RunSize.ts                    how many languages or locations a run checks (language count, location count, location range)
  SoftChecks.ts                 soft checks that wait for the end of their language or location (used with LoopGuard)
  Canary.ts                     canary mode: spoils one value per test on purpose (see "Canary run")
  Evidence.ts                   screenshots of failures (see "Screenshots of failures")
  ReadJSON.ts                   reads the data files in data/ and describes their rows (types)
configs/
  runconfig.json                run settings (language count, countries, URL)
  RunConfig.ts                  reads runconfig.json, environment variables win
eld-language-detection/
  languageDetector.mts          detectLanguage(): language of a text, on top of the eld library
data/                           expected results, one JSON file per check
.github/workflows/playwright.yml  CI: sharded run with one merged report
docs/                           working notes (local only, git-ignored)
```

### Data files (`data/`)

| File | Used for |
|---|---|
| `expectedSideMenuExpanded.json` | Expected expanded side-menu text per language, in two columns: `Expected Text` (the usual menu) and `Expected Text New Layout` (the new menu with a "More" group) |
| `expectedSideMenuCollapsed.json` | Expected collapsed side-menu text per language, in two columns: `Expected Text` (drawn labels) and `Expected Text New Layout` (the icon-only form, words from the aria-labels); a row may have `Alternatives` like the expanded file (only Azərbaycan and Svenska do; `{home}` is used by both columns, `{you}` only by the usual one) |
| `languages.json` | **The list of languages the tests go through**, one row each: `Language`, `Expected Language` (what eld has to detect), `Expected Attribute` (the `<html lang>` value), `Detection Skipped` (true for the 2 languages eld cannot detect) |
| `countryCodes.json` | Expected country code per region, found by the location's name (a location that is new on the page stops with "No row for X in countryCodes.json") |
| `expectedSearchFilter.json` | Expected search-filter popup text per language |

The expected texts are looked up by language name (`readJsonByName` in `utils/ReadJSON.ts`), so the order of their rows does not matter; a missing or doubled language stops with an error that names the file.

#### Allowed versions of the expanded side menu

`expectedSideMenuExpanded.json` does not hold one fixed text per language. Each row has a **base text** with `{placeholders}` where YouTube changes the menu, and the allowed texts of each placeholder:

```json
{
  "Language": "Afrikaans",
  "Expected Text": "Tuis Kortvideo's ... Flieks en TV {slot} {premium} YouTube Kids Aangeegeskiedenis",
  "Alternatives": {
    "slot":    ["Regstreeks", "Ophef", ""],
    "premium": ["YouTube Premium", "Probeer Premium vir $0"]
  }
}
```

The test fills each placeholder with each of its options (3 x 2 = 6 texts here; the real row also has a `charts` list and an `Expected Text New Layout` for the new menu, but this usual text has no `{charts}`, so it stays at 6; `""` means the entry is missing) and the page text has to equal one of them. The first option of each list is the usual one: a failure is shown against it. The log says which version matched, for example `version: slot=Regstreeks premium=YouTube Premium`. To allow a new form, add its text to the list in the data file (for example a new promo wording to `premium`); no code changes. `YouTube Music`, `YouTube TV` and `YouTube Labs` are removed from both sides before comparing.

**Two layouts.** YouTube serves one of two expanded side menus per browser session (seen on CI runs #142, #147, #148, #150, #152 and #153, on a local run, and in the Java twin). The usual one lists Home, Shorts, Subscriptions, You, History, ... Report history. The new one lists only Home, Shorts and Subscriptions and folds the rest behind a "More" row (YouTube Premium, Music, Kids, ..., Memberships; no You, History or Report history). The test asks the page which one it shows, opens "More" once in the new menu (clicking it again would fold it), and compares against the matching column: `Expected Text` for the usual menu, `Expected Text New Layout` for the new one. The page draws the menu entry by entry, so the check waits until it is sure: a More row means new, more than 3 usual entries means usual, and if neither shows up within 8 seconds it is an error that retries the language (nightly run #155 once took a menu that was still being drawn for the usual one; offline test P8). Each column accepts only its own menu; the offline tests H7 to H9 check that the two never accept each other's text. The new text uses `{premium}` (and `{home}` for Azərbaycan) from the same `Alternatives`, but never `{slot}`: the Live entry is written out in the text. It also has an optional `{charts}` right after the Live entry (`"charts": ["", "<word>"]`: the entry is missing or shown, in the language of the page): some sessions show a "Charts" entry there, others do not (first seen in the Java twin's nightly #705). A wrong place or a doubled entry is still rejected; the usual text has no `{charts}`. The log line `Side menu layout | <language> | new|usual` shows which one was read, and the summary counts `new layout`. The new texts were first captured live in the Java twin (India) and matched CI run #148 (US) on all 53 languages. When a run shows another wording of the new menu, add it to `Alternatives` (or write it into the text); do not loosen the compare.

The expected text comes from the live site, so it goes out of date when YouTube changes its menus. When a check starts failing on many languages at once with the same small difference, the sheet is probably stale.

## Configuration

### `configs/runconfig.json`

| Key | Meaning |
|---|---|
| `runForAllLanguages` | `true` runs every language row; `false` runs only `languageCount` rows |
| `languageCount` | How many languages to run when `runForAllLanguages` is `false` |
| `runForAllLocations`, `locationCount` | The same two settings for the country (location) tests. Currently `false` and `10`: a local run and a push or pull-request run on CI check 10 locations: the first 5 of each half of the list (Algeria to Austria, and Lithuania onwards). Note that when `runForAllLocations` is `true`, `locationCount` is ignored. A count of 0 or less, or above the number of rows (for example `locationCount` 200 with 111 locations), stops the test with an error that names the key and both numbers, whether the count comes from the file or from an environment variable |
| `Url` | Start page |
| keys ending in `CI` | The same settings for scheduled runs (see below) |

Every key can be overridden with an environment variable of the same name, and the variable wins over the file. For a quick run of 10 languages:

```
# PowerShell
$env:runForAllLanguages = "false"; $env:languageCount = "10"; npx playwright test tests/YtMasterSafeActions.spec.ts

# Git Bash / Linux / macOS
runForAllLanguages=false languageCount=10 npx playwright test tests/YtMasterSafeActions.spec.ts
```

Setting `IS_CRON=true` makes the tests read the `...CI` keys instead. The workflow sets it only for the nightly run, which has `runForAllLocationsCI` on and so checks all locations. With only 10 locations the two country tests keep their names (`Algeria_to_Liechtenstein`, `Lithuania_to_Zimbabwe`) but each covers just the first 5 locations of its half.

### `playwright.config.ts`

The settings that differ between a local run and a CI run sit side by side in two objects, `local` and `ci`, at the top of the file. Everything else is shared.

| Setting | Local | CI (`CI=true`) |
|---|---|---|
| `retries` | 1 | 1 (0 in a canary run; this config sets it). Exception: `verifyingSideMenuText_Expanded` and `verifyingSideMenuText_Collapsed` have 0 (set in the spec, see below) |
| `forbidOnly` (fail if `test.only` is left in) | off | on |
| `globalTimeout` (limit for the whole run) | none | 80 minutes, so the 90-minute job still has time to upload the reports |
| `trace` | kept on failure | kept only for the first run of a test, and only if it failed (the retry is not traced; set to `'off'` for smaller artifacts) |
| `video` | kept on failure | off |
| Reporters | HTML (never opens by itself) and Allure | blob (merged into one HTML report afterwards) and Allure |

Shared by both: one project per chosen browser (see Browsers below) at 1920x1080, headless, 2 workers (`PW_WORKERS=3` changes it for one run), a 40-minute test timeout, a 30-second action timeout, `slowMo` of 250 ms, screenshots off.

With `CANARY=true` (the canary run, see Canary run above) `playwright.config.ts` turns the retries and the trace off, because every test is meant to fail.

To try the CI settings on your machine: `CI=true npx playwright test` (PowerShell: `$env:CI = "true"; npx playwright test`). Open the local HTML report with `npm run report`.

### Screenshots of failures

Screenshots are taken only where something went wrong, on local runs and on CI (`utils/Evidence.ts`). A passing item never gets one.
- A check of an item failed (text, detected language, `<html lang>`, country code): the picture is taken right after the page was read and before the next click, so it shows the page as it was checked.
- An item threw an error: the picture is taken before `LoopGuard` reloads the page. If the reload fails too, or the loop stops early, there is one more picture.
- Small problems that are only logged (settings menu not open, menu never stable, side menu not collapsing, `<html lang>` unreadable) get a picture too.
- A failure outside the loops (opening the page, the first list) is covered by `screenshot: 'only-on-failure'` in `playwright.config.ts`.

Each picture is a JPEG with a text note next to it (time, item, attempt, url, title, readyState, html lang). The name is `s<number>_<item>_<kind>_a<attempt>`, for example `s03_Deutsch_check-failed_a1`; the number counts the pictures of the test, so they sort in the order they were taken. At most 15 per test (3 in a canary run). The plan and the reasons are in `docs/31-screenshot-evidence-plan.md` (local note).

### Browsers

By default the tests run in Playwright's Chromium only. Choose others with the `BROWSERS` environment variable:

| Value | Runs |
|---|---|
| (not set) | `chromium` |
| `firefox` | one browser |
| `chromium,webkit` | several browsers (names are not case sensitive, spaces are ignored, a repeated name runs once) |
| `all` | `chromium`, `chrome`, `edge`, `firefox` and `webkit` |

```
# PowerShell
$env:BROWSERS = "firefox"; npx playwright test tests/YtMasterSafeActions.spec.ts

# Git Bash / Linux / macOS
BROWSERS=chromium,webkit npx playwright test tests/YtMasterSafeActions.spec.ts
```

- Every chosen browser runs every test, so two browsers take twice as long. With `all` the safe spec lists 45 tests (9 per browser).
- An unknown name stops the run with a message that lists the valid ones.
- `chrome` and `edge` use the Google Chrome and Microsoft Edge installed on the machine. `chromium`, `firefox` and `webkit` need `npm run install:browsers` once.
- The Chromium launch flags (`--start-maximized`, `--disable-translate` and `--disable-features=Translate,TranslateUI`) exist only in Chromium based browsers, so only `chromium`, `chrome` and `edge` get them. The tests do not hide that the browser is automated: the flag `--disable-blink-features=AutomationControlled` that did this was removed on 2026-11-22.
- The expected data was captured in Chromium, so Firefox and WebKit can show small differences in text or layout. CI installs only Chromium. To run other browsers there, set `BROWSERS` in the workflow's `env:` and install them in the install step.

## How the tests work

1. Open youtube.com, open the settings menu, open the language list.
2. For each language row: pick the language, wait for the page to reload, read the part of the UI that the test checks (side menu, settings menu, filter popup or logo), and compare it with the expected data or detect its language.
3. Open the language list again for the next language.

`SafeActions` (a port of the Java class of the same name) is used for clicks and for reading element lists in the safe spec. It waits until an element is visible and enabled, tries up to 3 times, refreshes the page between the later attempts, falls back to a DOM click, and throws a clear error when everything fails. `safeDomClick` is used for language clicks, so Playwright does not wait for the page navigation the click starts.

### Per-item retry (LoopGuard)

Every test is a long loop over about 50 languages or locations, and each step reloads the whole page. One slow page or one missing element used to end the loop at that point, so the languages after it were never checked, and the only recovery was to run the whole test again. `utils/LoopGuard.ts` (ported from the Java project) handles this one item at a time:

1. Each language or location runs in its own `try/catch`.
2. If it throws, the page is brought back to where the loop starts (reload, reopen the language list), and **only that item is run again**.
3. If the retry passes, it is only logged (`passed on the retry`). The checks that failed in the first attempt are dropped (and counted in the summary), because the retry does them again and its result is the one that counts. A check that fails in an attempt that finishes normally is never dropped. If it fails again, one failure is recorded for that item (`Failed at Dansk (also failed on retry) | ...`) and the loop moves on to the next one.
4. Opening the language or location list for the NEXT item happens after the item has passed (`prepareNext`). If that step fails, the item that passed is not blamed and not run again: the failure is logged as `Could not get the page ready after X`, the page is brought back once, and the next item carries on (it reports its own failure if the page is still not ready).
5. A passing item resets the failure counts. The loop stops early after 3 environment failures in a row (network error, browser closed) or 5 other failures in a row (missing element, code error), and records `Aborted at X | ... remaining items not checked`.

**Why it is a good addition**

- **Nothing is lost:** the languages already checked and the failures already recorded are kept. The retry repeats one item, not the whole loop, so a failure at language 40 no longer costs the other 39 or the 10 after it.
- **Only real failures are reported:** a one-off hiccup that passes on the retry does not fail the test. A language that fails twice is listed by name with the error type, the element, the reason and the page URL.
- **Quick stop when the environment is broken:** if the network or browser is down, the loop does not spend the test timeout trying every remaining language.
- **Cheaper than a whole-test retry:** repeating one item takes seconds, repeating the loop takes about half an hour.

The test-level `retries: 1` is still on, and it works together with LoopGuard. LoopGuard covers a failing item inside a loop. The test retry covers a failure outside it (opening the page, the first language list). On CI the trace is kept for the first failed run of a test and not for its retry, and no video is recorded, so the artifacts stay small.

**No test retry for the two side-menu text tests.** `verifyingSideMenuText_Expanded` and `verifyingSideMenuText_Collapsed` sit in an untitled `test.describe` with `retries: 0` (the test names do not change). Reason: Playwright retries every failed test the same way, and a failed soft check (a wording mismatch) counts as a failure. A wording mismatch means YouTube's live text differs from the data file, and a fresh browser sees the same text, so the retry cannot pass and only costs time (run #121: 303 s and 252 s). LoopGuard still retries each language once inside the loop. Cost: a failure outside the loop (opening the page, the first language list) is not retried for these two tests. Playwright cannot retry only some kinds of failure (the retry count is fixed before the run starts), so the choice is per test. If you want one of them back on the global retry, take it out of that `describe`. Full reasoning: D33 in the local `docs/DECISIONS.md`.

### Language detection

Detection uses the [`eld`](https://www.npmjs.com/package/eld) library through `eld-language-detection/languageDetector.mts`. `eld` has no model for Afrikaans and Bahasa Indonesia (it answers Dutch for Afrikaans and English or Malay for Bahasa Indonesia), so those two have `Detection Skipped: true` in `languages.json` and only their `<html lang>` value is checked. Bosanski (Croatian) and Dansk (Danish) were skipped too until run #65; they matched in every test of runs #58 and #65 and are checked again.

## CI (GitHub Actions)

`.github/workflows/playwright.yml` runs `tests/YtMasterSafeActions.spec.ts` on push and pull request to `main` or `master`, on manual run, and every night at 01:43 IST (cron `13 20 * * *`, since GitHub cron uses UTC). The nightly run sets `IS_CRON=true`, so it reads the `...CI` keys in `runconfig.json`. First the `offline-checks` job runs `tests/FallbackMechanisms.spec.ts` (the safety layers and the data checks, on fake pages, about a minute); if it fails, nothing else runs. Then the workflow splits the tests into 4 shards, uploads each shard's blob report, then merges them into a single HTML report that is uploaded as the **`playwright-report`** artifact. Each shard also uploads its Allure results; a final step puts them together and uploads one **`allure-report`** artifact (download it, unzip it and open the folder with `npx allure open <unzipped folder>`; Allure pages do not work when opened straight from the file system).

### CI gates, lost shards and failed tests

The workflow runs in this order: **offline-checks**, then the 4 test **shards**, then **merge-reports** (the file starts with the same summary).

- **offline-checks** runs `tests/FallbackMechanisms.spec.ts` (safety layers and the data checks of the language and country files, on fake pages, no YouTube). If it fails, the shards and merge-reports are skipped. It writes no blob report or Allure results and uploads no artifact, so merge-reports can never pick up its results.
- A **shard** goes red when one of its tests fails or its setup breaks. That is what makes the run red.
- **merge-reports** stays green when the reports were published, even if tests failed or a shard was lost. It checks that all 4 shards sent a report, that every test of the spec has a result, and which tests failed (a test that fails and then passes on its retry counts as passed). A problem is shown in three places: a red box on the report hub page, an error annotation on the run, and the run's job summary. In a canary run it checks the other way round: every test must have failed (`Canary: N tests failed, M passed`). Publishes are serialized (one `gh-pages` publish at a time, the next one waits instead of being cancelled), because GitHub Pages rejects a deployment while the previous one is still running.

Manual switches (Actions, "Playwright tests", Run workflow). Never tick the two health checks on a normal run; they replace the published hub page, so run a normal one afterwards.

| Switch | What it does | What you must see |
|---|---|---|
| `canary` | every test is spoiled on purpose and must fail; reports go to `canary/` | all shards red, merge-reports green, `Canary: N tests failed, 0 passed`, the real reports untouched |
| `check_lost_shard` | health check: shard 2 fails before its tests start | shard 2 red, the other shards green, merge-reports green, red box, annotation and summary naming shard 2's tests |
| `check_failed_tests` | health check: every test fails on purpose (the canary values are used for the test step only), the run is judged as a normal one | every shard red, merge-reports green, reports published to the normal folders, red box listing all failed tests |

### Published reports (GitHub Pages)

On a push to `main` or `master`, a manual run or the nightly run, the merge job also publishes the reports to the `gh-pages` branch (pull requests only build them):

- `index.html`: a landing page with links to both reports and the run number, commit and time (from `.github/pages/index.html`)
- `allure/`: the Allure report. Before it is generated, the `history` folder of the previous published report is copied in, so the trend graphs carry over from run to run
- `playwright/`: the merged Playwright HTML report

Each publish replaces the whole branch with one new commit, so `gh-pages` never grows. GitHub refuses a push with a file over 100 MB (the trace of one failing 53-language test reached 120 MB in nightly run #155), so before the push every file over 90 MB is left out of the published report and a warning annotation names it; the run artifacts still hold the full file. One-time setup: in the repository go to Settings, Pages, choose "Deploy from a branch", branch `gh-pages`, folder `/ (root)`. The first run creates the branch. The merge job has `contents: write` permission (set in the workflow file) to push it. Pages on a private repository depends on the GitHub plan.

The expected data was captured from India. GitHub's runners are in the US, so menus, wording and country codes can differ there.

## Known issues

This tests a page that the project does not control, so some failures are not bugs in the tests:

- YouTube changes menus without notice. For example "YouTube Music" and "YouTube TV" appear in the side menu in some runs and not in others, so the first test leaves both out of its comparison. "YouTube Labs" appeared in the same way and is treated as optional too, until several runs show whether it belongs in the expected data.
- YouTube serves the search box in two forms per browser session: the usual `<input>` and the "Ask YouTube" form, a `<textarea role="combobox">` (nightly run #157; the first attempt of one test waited 30 s for the old form and only the whole-test retry passed). The page object finds both with one locator (offline test P9).
- The side menu can still be filling up right after a language switch (one run read only the first 5 entries). The menu is read again until the text is the same on 3 reads in a row, about a second per read.
- A language switch reloads the whole page, and some languages (Greek in particular) sometimes load slowly or hang.
- Long loops of many language switches can fail at a different place from run to run. LoopGuard (above) retries the failed language once and keeps going, so one bad language no longer hides the rest.
- YouTube changes the expanded side menu in known ways: the Hype / Live slot holds the Live word, the Hype word or nothing, and the "YouTube Premium" entry is sometimes replaced by a localized promo with a price. These are the **allowed versions** of the data file (see "Allowed versions" below). A form that is in none of them fails with the usual Expected / Received diff, and is added to the data once it has been checked on the page. The Live words and promo texts come from CI page text (the Java and TypeScript reports), not from the YouTube site itself, and the promo contains a price that may differ by region.

- **The collapsed side menu comes in two forms; in the icon-only one the words are not drawn.** In some browser sessions YouTube serves the narrow collapsed menu as four icons (Home, Shorts, Subscriptions, More; the usual menu has You as the fourth) whose words are in the page but not drawn: the visible text is empty, and each word is only the `aria-label` of the entry's link (`a#endpoint`). YouTube decides per browser session, so one test of a run can get the icon-only form while another gets the usual one (seen on CI runs #145, #146, #147, #148, #150 and #151; cause UNVERIFIED, probably an experiment on YouTube's side). The page object reads whichever form it finds and says which, the test logs `Collapsed menu variant | <language> | usual|icon-only` and counts `icon-only layout` in the summary. Each form has its own expected text (`Expected Text` for the usual one, `Expected Text New Layout` for the icon-only one, 53 rows, first read live by the Java twin on 2026-12-19) and accepts only its own menu. The language test sends the aria-label words to the detector; run offline over all 53 word sets, the detector disagrees only for Afrikaans and Bahasa Indonesia, which are already skipped (the `<html lang>` check always runs). If an entry has neither visible text nor an aria-label, the test still stops with the error "Read the collapsed side menu text but it is empty" after 5 items and logs the entries (`Collapsed menu without drawn labels | ...`). Proved live: the Java twin (language test, 5 of 5) and one local run here on 2026-12-19 (text test, 3 languages, all icon-only, 3 of 3 matched). UNVERIFIED on CI for this repo.

The notes in `docs/` (local only, not committed) list every failure type seen, everything that was tried, and the run results. Start with `docs/README.md`.

## License

MIT. See [LICENSE](LICENSE).
