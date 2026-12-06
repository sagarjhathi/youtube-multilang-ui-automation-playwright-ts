import { Locator, Page } from "@playwright/test";
import { attachShot } from "./Evidence";


class GenericUtility {

    private page: Page;

    constructor(page: Page) {
        this.page = page;
    }

    /** Joins the text of all the items into one string, separated by a space. */
    public async joinTexts(items: Locator[]): Promise<string> {
        const texts = await Promise.all(items.map(item => item.innerText()));
        return texts.join(" ");
    }

    public async readHtmlLang(): Promise<string | null> {
        console.log("readHtmlLang() - locating <html> and reading lang property");
        try {
            const html: Locator = this.page.locator("//html");
            const langProp: string | null = await html.getAttribute("lang");
            console.log("Language attribute read: " + langProp);
            return langProp;

        } catch (error) {
            console.error("Failed to read html lang attribute: " + error);
            await attachShot(this.page, "lang-attr-unreadable", "page");
            return null;
        }
    }

    public async clickEnter(locator: Locator): Promise<void> {
        console.log("clickEnter(" + locator + ")");
        await locator.press("Enter");
        console.log("Sent ENTER to " + locator);
    }
}

export default GenericUtility;
