import { Locator, Page } from "@playwright/test";
import SafeActions from "../utils/SafeActions";
import GenericUtility from "../utils/GenericUtility";
import { attachShot } from "../utils/Evidence";

/** Which collapsed side menu the page showed: the usual one (labels drawn) or the icon-only one (labels only in the aria-label of each entry's link). */
export type CollapsedMenuVariant = "usual" | "icon-only";

class YtLandingPage {

    private page: Page;
    private safeActions: SafeActions;
    private genericUtility: GenericUtility;

    // after a language is picked the page can take a while to load, wait up to 2 minutes (like Selenium, which waits for the whole page)
    private static LANGUAGE_PAGE_LOAD_TIMEOUT = 120000;

    // a menu is read again until 3 reads in a row match, at most this many extra reads, this many ms apart
    private static MENU_STABLE_READS = 10;
    private static MENU_STABLE_WAIT = 500;

    // the layout question waits at most this long (ms) for the menu to be drawn, asking again every LAYOUT_POLL ms
    private static LAYOUT_WAIT = 8000;
    private static LAYOUT_POLL = 250;

    // put in front of the aria-label words while reading the collapsed menu, so one read can tell "drawn text" from "icon-only words"
    private static ICON_ONLY_MARK = "icon-only|";

    // top bar
    private settingsButton: Locator;               // the Settings button at the top right
    private sideMenuButton: Locator;               // the hamburger button at the top left (opens and closes the side menu)
    public searchBox: Locator;
    private countryCodeLabel: Locator;            // the country code next to the YouTube logo

    // side menu
    private expandedSideMenuEntries: Locator;
    private sideMenuMoreRow: Locator;           // the "More" row of the reduced side menu (CI runs #142, #147, a local run on 2026-12-18); it opens a collapsible section
    private sideMenuMoreItems: Locator;         // the entries inside that section
    private newLayoutSideMenuEntries: Locator;  // every visible entry of the new menu except the More row
    private collapsedSideMenuEntries: Locator;
    private collapsedSideMenuLinks: Locator;       // the link inside each collapsed entry (a#endpoint): in the icon-only menu its aria-label holds the word

    // settings menu (the popup of the Settings button)
    private settingsMenu: Locator;                // the whole popup
    public settingsMenuRow: Locator;              // one row of it, visible only while the menu is open
    private languageRow: Locator;                  // the "Language" row of the settings menu
    private locationRow: Locator;                  // the "Location" row of the settings menu
    private locationRows: Locator;                 // the rows of the open location list

    // search filter popup on the search results page
    private searchFilterButton: Locator;
    private searchFilterPopup: Locator;
    private searchFilterCloseButton: Locator;

    constructor(page: Page) {
        this.page = page;
        this.safeActions = new SafeActions(page);
        this.genericUtility = new GenericUtility(page);

        this.settingsButton = page.locator("//ytd-topbar-menu-button-renderer[@class='style-scope ytd-masthead style-default']").first();     // the host element, same locator as the Java project (the inner <a> is not always in the page)
        this.sideMenuButton = page.locator("//ytd-topbar-logo-renderer[@id='logo']/preceding-sibling::*[@id='guide-button']");
        // YouTube serves the search box in two forms per browser session: the usual <input>, and (seen in nightly run #157) the "Ask YouTube"
        // form, a <textarea role="combobox"> with the extra class ytSearchboxComponentInputTextArea. Both are the same box for the tests.
        this.searchBox = page.locator("//input[@class='ytSearchboxComponentInput yt-searchbox-input title'] | //textarea[contains(@class,'ytSearchboxComponentInput') and contains(@class,'yt-searchbox-input')]");
        this.countryCodeLabel = page.locator("(//span[@id='country-code'])[1]");

        this.expandedSideMenuEntries = page.locator("//ytd-guide-entry-renderer[@class='style-scope ytd-guide-section-renderer']").filter({ visible: true });
        // Structure read from a Playwright trace of a local run (2026-12-18): ytd-guide-collapsible-section-entry-renderer > #header > #header-entry (the More row), and #section-items-wrapper > #section-items (the hidden entries)
        this.sideMenuMoreRow = page.locator("//ytd-guide-collapsible-section-entry-renderer//*[@id='header-entry']").first();
        this.sideMenuMoreItems = page.locator("//ytd-guide-collapsible-section-entry-renderer//*[@id='section-items']//ytd-guide-entry-renderer");
        this.newLayoutSideMenuEntries = page.locator("//ytd-guide-entry-renderer[not(@id='header-entry')]").filter({ visible: true });
        this.collapsedSideMenuEntries = page.locator("//ytd-mini-guide-renderer[@class='style-scope ytd-app']//ytd-mini-guide-entry-renderer");
        this.collapsedSideMenuLinks = this.collapsedSideMenuEntries.locator("a#endpoint");     // read live 2026-12-19 by the Java twin: every entry has <a id="endpoint" aria-label="Home">

        this.settingsMenu = page.locator("//ytd-multi-page-menu-renderer");
        this.settingsMenuRow = page.locator("//ytd-multi-page-menu-renderer//ytd-compact-link-renderer").filter({ visible: true }).first();     // language independent
        this.languageRow = page.locator("(//div[@id='content-icon'])[2]");
        this.locationRow = page.locator("(//div[@id='content-icon'])[4]");
        this.locationRows = page.locator("//yt-multi-page-menu-section-renderer[@class='style-scope ytd-multi-page-menu-renderer']//ytd-compact-link-renderer").filter({ visible: true });

        this.searchFilterButton = page.locator("//div[@id='filter-button']");
        this.searchFilterPopup = page.locator("//ytd-search-filter-options-dialog-renderer[@class='style-scope ytd-popup-container']");
        this.searchFilterCloseButton = page.locator("//yt-icon[@icon='close']");
    }

    // ------------------------------------------------------------------
    // Opening the page and the lists
    // ------------------------------------------------------------------

    /** Waits until the page has finished loading and the top bar is usable. Pass a timeout (ms) to wait longer than the defaults. */
    public async waitForPageToLoad(timeoutMs?: number): Promise<void> {
        await this.page.waitForLoadState("load", { timeout: timeoutMs });
        await this.searchBox.waitFor({ timeout: timeoutMs });
        await this.settingsButton.waitFor({ timeout: timeoutMs });
    }

    public async openLandingPage(): Promise<void> {
        await this.page.goto("https://www.youtube.com/");
        await this.waitForPageToLoad();
        console.log("Opened YouTube landing page.");
    }

    /** Opens the settings menu, then its language list. */
    public async openLanguageList(): Promise<void> {
        await this.safeActions.safeClick(this.settingsButton);
        await this.recoverSettingsMenuIfClosed();
        await this.safeActions.safeClick(this.languageRow);
    }

    /** Opens the settings menu, then its location list. */
    public async openLocationList(): Promise<void> {
        await this.safeActions.safeClick(this.settingsButton);
        await this.recoverSettingsMenuIfClosed();
        await this.safeActions.safeClick(this.locationRow);
    }

    /** True while the settings menu is open (at least one of its rows is visible). */
    public async isSettingsMenuOpen(): Promise<boolean> {
        return await this.settingsMenuRow.isVisible();
    }

    /**
     * The rows of the settings menu exist only while the menu is open, but the click on the settings button is
     * sometimes missed (for example right after a page load). Then the click on the language or location row can never succeed,
     * because its retries reload the page, which closes the menu again. So: do nothing if the menu is open, wait for its rows to
     * show up (the wait comes first, so a menu that is just opening is not closed by a second click), and only then click again.
     * The settings button has no aria-pressed / aria-expanded (checked on the live page), so the visible rows are the only
     * signal. No number is written here: the wait is Playwright's action timeout from playwright.config.ts (30 s).
     */
    public async recoverSettingsMenuIfClosed(): Promise<void> {
        if (await this.isSettingsMenuOpen()) {
            return;
        }
        try {
            await this.settingsMenuRow.waitFor({ state: "visible" });
            return;
        } catch {
            // still closed, handled below
        }
        console.log("Settings menu is not open after the click, clicking the settings button again");
        await this.safeActions.safeClick(this.settingsButton);
        await this.settingsMenuRow.waitFor({ state: "visible" }).catch(async () => {
            console.log("Settings menu is still not open after the second click");
            await attachShot(this.page, "menu-not-open", "settings menu");
        });
    }

    // ------------------------------------------------------------------
    // Side menu
    // ------------------------------------------------------------------

    /** Clicks the hamburger only when the side menu is collapsed (its button has aria-pressed="true" while the menu is open), so an open menu is never closed. */
    public async expandSideMenuIfCollapsed(): Promise<void> {
        const menuButton: Locator = this.sideMenuButton.locator("button");
        for (let attempt = 1; attempt <= 2; attempt++) {
            if ((await menuButton.getAttribute("aria-pressed")) === "true") {
                return;
            }
            console.log("Side menu is collapsed, expanding it, attempt " + attempt);
            await this.sideMenuButton.click();
            await this.expandedSideMenuEntries.first().waitFor({ timeout: 5000 }).catch(() => {});
        }
        // Without this the caller went on with a collapsed menu and a later check blamed the layout, not the menu that never opened.
        if ((await menuButton.getAttribute("aria-pressed")) !== "true") {
            throw new Error("Side menu did not expand after 2 clicks on the menu button (aria-pressed is still not true)");
        }
    }

    /**
     * YouTube serves one of two expanded side menus per browser session (CI runs #142, #147, #148, a local run on 2026-12-18, and the Java
     * twin): the usual one (Home ... Report history) and a new one with only Home, Shorts, Subscriptions and a "More" row that folds the rest
     * (YouTube Premium, Music, Kids, ..., no You/History). True when the More row is there. It stays true after More is opened, because the
     * row keeps its text, so this can be asked again at any time. Call it with the side menu expanded.
     *
     * The menu is drawn entry by entry, so the More row can be missing for a moment while Home, Shorts and Subscriptions are already there
     * (nightly run #155: one row was taken for the usual menu, read with 3 entries and failed). A missing More row is therefore only believed
     * when the usual menu is really there, which has more than 3 entries. If neither shows up in LAYOUT_WAIT ms the answer is not known:
     * that is an error that names the problem (never a guess), so the loop retries the language.
     */
    public async isNewSideMenuLayout(): Promise<boolean> {
        const deadline = Date.now() + YtLandingPage.LAYOUT_WAIT;
        for (;;) {
            if (await this.sideMenuMoreRow.isVisible()) {
                return true;
            }
            if ((await this.expandedSideMenuEntries.count()) > 3) {
                return false;
            }
            if (Date.now() >= deadline) {
                throw new Error("Could not tell the side menu layout: after " + YtLandingPage.LAYOUT_WAIT + " ms there is no More row and the usual menu has " + (await this.expandedSideMenuEntries.count()) + " entries (3 or less) | page=" + this.page.url());
            }
            await this.page.waitForTimeout(YtLandingPage.LAYOUT_POLL);
        }
    }

    /**
     * Text of the new expanded side menu: opens the More group when it is still folded, then reads every entry except the More row itself
     * (it is only the handle; its text is "More" in every state). The group is clicked at most once here, because a second click folds it again.
     * Reads with readUntilStable like the other menus, so a list that is still filling up is read again.
     */
    public async readNewLayoutSideMenu(): Promise<string> {
        if (!(await this.sideMenuMoreItems.first().isVisible())) {
            console.log("The side menu shows a More row (new layout), opening it");
            await this.sideMenuMoreRow.click();
            await this.sideMenuMoreItems.first().waitFor({ state: "visible", timeout: 5000 }).catch(() => console.log("The More entries did not show up after the click"));
        }
        return await this.readSideMenuText(this.newLayoutSideMenuEntries);
    }

    /**
     * Collapses the side menu, and only when it is expanded (its button has aria-pressed="true" while the menu is open, same
     * signal as expandSideMenuIfCollapsed), so it is safe to repeat and does nothing when the page starts collapsed.
     * The click is sometimes missed, so the collapsed entries are given 3 seconds to show up; if they do not and the menu
     * is still expanded, it is clicked once more. A menu that did collapse is never clicked again, that would open it.
     */
    public async collapseSideMenuIfExpanded(): Promise<void> {
        const menuButton: Locator = this.sideMenuButton.locator("button");
        if ((await menuButton.getAttribute("aria-pressed")) !== "true") {
            return;
        }
        await this.safeActions.safeClick(this.sideMenuButton);
        try {
            await this.collapsedSideMenuEntries.first().waitFor({ state: "visible", timeout: 3000 });
            return;
        } catch {
            // the collapsed entries are not there yet
        }
        if ((await menuButton.getAttribute("aria-pressed")) === "true") {
            console.log("Side menu did not collapse after the click, clicking the menu button again");
            await attachShot(this.page, "menu-collapse-failed", "side menu");
            await this.safeActions.safeClick(this.sideMenuButton);
        }
    }

    // ------------------------------------------------------------------
    // Picking a language or a location
    // ------------------------------------------------------------------

    /** The text of a language in the open list, as a locator. */
    public languageByName(name: string): Locator {
        return this.page.locator("//yt-multi-page-menu-section-renderer[@class='style-scope ytd-multi-page-menu-renderer']//yt-formatted-string[@id='label' and text()='" + name + "']");
    }

    /** Clicks the language in the open list and waits for the page to load in that language. */
    public async pickLanguage(name: string): Promise<void> {
        console.log("Picking the language " + name);
        await this.safeActions.safeDomClick(this.languageByName(name));
        await this.waitForPageToLoad(YtLandingPage.LANGUAGE_PAGE_LOAD_TIMEOUT);
    }

    /** All rows of the open location list that have a text. */
    public async getLocationRows(): Promise<Locator[]> {
        const started = Date.now();
        await this.locationRows.first().waitFor();
        // The same filter as locationAt, so a position in this list and a position in locationAt always mean the same row.
        const rowsWithText: Locator[] = await this.locationRows.filter({ hasText: /\S/ }).all();
        console.log("Fetched the location list, count = " + rowsWithText.length + " in " + (Date.now() - started) + " ms");
        return rowsWithText;
    }

    /**
     * The row at this position among the rows that have a text, the same position getLocationRows gives. It is a lazy locator, so no row
     * is read here: pickLocation used to read the text of every row (about 111 reads) for each of the up to 111 picks of a run.
     */
    public locationAt(index: number): Locator {
        return this.locationRows.filter({ hasText: /\S/ }).nth(index);
    }

    /** Clicks the location at this position in the open list, waits for the page to load, and returns the name of the location. */
    public async pickLocation(index: number): Promise<string> {
        await this.locationRows.first().waitFor();
        const row = this.locationAt(index);
        const locationName = await row.innerText();
        await this.safeActions.safeClick(row);
        await this.waitForPageToLoad();
        return locationName;
    }

    // ------------------------------------------------------------------
    // Reading the page
    // ------------------------------------------------------------------

    /**
     * Reads a menu text again and again until it is not empty and the same on 3 reads in a row (about a second).
     * After a language switch a menu can still be filling up (a read once returned only the first 5 entries) or not be open yet.
     * Returns the last text read, also when it never became stable (the caller decides if that is an error).
     */
    private async readUntilStable(read: () => Promise<string>): Promise<string> {
        let previous = await read();
        let sameReads = 1;
        for (let attempt = 1; attempt <= YtLandingPage.MENU_STABLE_READS && sameReads < 3; attempt++) {
            await this.page.waitForTimeout(YtLandingPage.MENU_STABLE_WAIT);
            const current = await read();
            if (current !== previous) {
                console.log("The menu was still changing (" + previous.length + " then " + current.length + " characters), reading it again");
            }
            sameReads = current !== "" && current === previous ? sameReads + 1 : 1;
            previous = current;
        }
        if (sameReads < 3) {
            await attachShot(this.page, "menu-not-stable", "menu read");     // the caller decides if this is an error, the picture shows what was on the page
        }
        return previous;
    }

    /** Text of a side menu, all the items joined with a space. */
    private async readSideMenuText(menuItems: Locator): Promise<string> {
        return await this.readUntilStable(async () => await this.genericUtility.joinTexts(await this.safeActions.safeFindElements(menuItems)));
    }

    /** Text of the expanded side menu, all the items joined with a space. */
    public async readExpandedSideMenu(): Promise<string> {
        return await this.readSideMenuText(this.expandedSideMenuEntries);
    }

    /**
     * Text of the collapsed side menu, all the items joined with a space, and which variant it was.
     * Usual variant: the labels are drawn, the visible text is the menu text. Icon-only variant (YouTube serves it per browser session, seen on
     * CI runs #145 to #151): the four entries (Home, Shorts, Subscriptions, More) have their labels in the page but not drawn, so the visible
     * text is empty; the word of each entry is the aria-label of its link (a#endpoint). Then those words are joined and returned, and the
     * variant says "icon-only", so the caller compares against the matching expected text. An empty visible text AND no aria-label at all is
     * still an error that names the problem (never a value to compare), so LoopGuard stops after a few rows.
     */
    public async readCollapsedSideMenu(): Promise<{ text: string; variant: CollapsedMenuVariant }> {
        // One read = the visible text, or, when there is none, the aria-labels with a mark in front. readUntilStable then waits until the same
        // thing is read 3 times in a row, so a menu that is still loading is not mistaken for the icon-only one, and the icon-only one settles
        // in about a second (the same wait as the usual menu) instead of the whole empty-read wait.
        const read = async (): Promise<string> => {
            const visible = await this.genericUtility.joinTexts(await this.safeActions.safeFindElements(this.collapsedSideMenuEntries));
            if (visible.trim() !== "") {
                return visible;
            }
            const labels = (await this.readCollapsedMenuAriaLabels()).join(" ");
            return labels.trim() === "" ? "" : YtLandingPage.ICON_ONLY_MARK + labels;
        };
        const text = await this.readUntilStable(read);
        if (text.startsWith(YtLandingPage.ICON_ONLY_MARK)) {
            return { text: text.slice(YtLandingPage.ICON_ONLY_MARK.length), variant: "icon-only" };
        }
        if (text.trim() !== "") {
            return { text, variant: "usual" };
        }

        await this.logCollapsedMenuLabels();
        throw new Error("Read the collapsed side menu text but it is empty: the entries show no text and their links have no aria-label either (the icon-only variant of CI runs #145 to #151 normally has them, so YouTube may have changed it) | page=" + this.page.url());
    }

    /** The aria-label of the link of every collapsed entry, trimmed ("" where an entry has none). Read once, no waiting. */
    private async readCollapsedMenuAriaLabels(): Promise<string[]> {
        return await this.collapsedSideMenuLinks.evaluateAll(links => links.map(link => (link.getAttribute("aria-label") ?? "").trim()));
    }

    /**
     * Log only, never changes the result: the entries of the collapsed menu when the read found neither visible text nor an aria-label, with
     * the page language, so a run shows what the entries really contain. Per entry: its text content, the aria-label of its link
     * (a#endpoint, not of the entry itself: the entry has none) and its title. A failure to read them is logged and swallowed: the caller
     * still throws its own error.
     */
    private async logCollapsedMenuLabels(): Promise<void> {
        try {
            const entries = await this.collapsedSideMenuEntries.all();
            const labels: string[] = [];
            for (const entry of entries) {
                const found = await entry.evaluate(element => ({
                    text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
                    aria: element.querySelector("a#endpoint")?.getAttribute("aria-label") ?? null,
                    title: element.getAttribute("title"),
                }));
                labels.push(found.text + " [aria=" + found.aria + ", title=" + found.title + "]");
            }
            const htmlLang = await this.page.locator("html").getAttribute("lang");
            console.log("Collapsed menu without drawn labels | html lang=" + htmlLang + " | " + entries.length + " entries | " + labels.join(" | "));
        } catch (e) {
            console.log("Could not read the hidden labels of the collapsed menu: " + e);
        }
    }

    /** The text of the open settings menu, read once. */
    private async readSettingsMenuOnce(): Promise<string> {
        console.log("Reading the settings menu");
        return (await this.settingsMenu.innerText()).trim();
    }

    /**
     * Opens the settings menu, reads the text of its options, closes it again.
     * The text is read until it is not empty and the same on 3 reads in a row. An empty text (the menu did not open or is still
     * opening) is an error, so LoopGuard checks the language again; before it went on to the language detection as "Unknown".
     */
    public async readSettingsMenuText(): Promise<string> {
        await this.safeActions.safeClick(this.settingsButton);
        await this.recoverSettingsMenuIfClosed();
        const text = await this.readUntilStable(() => this.readSettingsMenuOnce());
        if (text === "") {
            throw new Error("Read the settings menu text but it is empty | page=" + this.page.url());
        }
        await this.safeActions.safeClick(this.settingsButton);
        return text;
    }

    /** The code written next to the YouTube logo. */
    public async readCountryCode(): Promise<string> {
        const countryCode = (await this.countryCodeLabel.innerText()).trim();
        console.log("Detected country code: " + countryCode);
        return countryCode;
    }

    // ------------------------------------------------------------------
    // Search box and search filter popup (search results page)
    // ------------------------------------------------------------------

    public async typeInSearchBox(text: string): Promise<void> {
        console.log("Typing into the search box: " + text);
        await this.searchBox.click();
        await this.searchBox.fill(text);
    }

    /** Opens the search filter popup on the search results page. */
    public async openSearchFilter(): Promise<void> {
        await this.safeActions.safeClick(this.searchFilterButton);
    }

    public async readSearchFilterText(): Promise<string> {
        return (await this.searchFilterPopup.innerText()).trim();
    }

    /** Closes the search filter popup. */
    public async closeSearchFilter(): Promise<void> {
        await this.safeActions.safeClick(this.searchFilterCloseButton);
    }

    // ------------------------------------------------------------------
    // Recovery after a failed language / location: LoopGuard runs one of these before it runs the item again.
    // They bring the page back to the state the loop starts from.
    // ------------------------------------------------------------------

    /** Page reloaded, language list open (the loops of the expanded side menu and the settings menu). */
    public async reopenLanguageList(): Promise<void> {
        await this.openLandingPage();
        await this.openLanguageList();
    }

    /** Page reloaded, side menu collapsed, language list open (the loops of the collapsed side menu). */
    public async reopenCollapsedLanguageList(): Promise<void> {
        await this.openLandingPage();
        await this.collapseSideMenuIfExpanded();
        await this.openLanguageList();
    }

    /** Page reloaded, location list open (the country code loops). */
    public async reopenLocationList(): Promise<void> {
        await this.openLandingPage();
        await this.openLocationList();
    }

    /** Page reloaded, search for "youtube" done (the search filter loops). */
    public async reopenSearchResults(): Promise<void> {
        await this.openLandingPage();
        await this.typeInSearchBox("youtube");
        await this.genericUtility.clickEnter(this.searchBox);
    }
}

export default YtLandingPage;
