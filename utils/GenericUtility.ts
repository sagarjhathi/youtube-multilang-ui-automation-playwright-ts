import test, { Locator, Page } from "@playwright/test";
import RunConfig from "../configs/RunConfig";
import { attachShot } from "./Evidence";


class GenericUtility{


    private page:Page;

    constructor(page:Page){
        this.page=page;
    }

    /** Title of the running test, used as a prefix in log messages. "no-test" outside a test. */
    private testName():string {
        try {
            return test.info().title;
        } catch {
            return "no-test";
        }
    }


	/** Joins the text of all the items into one string, separated by a space. */
	public async joinTexts(items:Locator[]):Promise<string> {
        const texts:string[]=[];
        for(const item of items){
            texts.push(await item.innerText());
        }
        return texts.join(" ");
    }

	public async readHtmlLang():Promise<string |null> {
        console.log("readHtmlLang() - locating <html> and reading lang property");
        try {
            const html:Locator = this.page.locator("//html");
            const langProp :string |null = await html.getAttribute("lang");
            console.log("Language attribute read: " + langProp);
            return langProp;

        } catch (error) {
            console.error("Failed to read html lang attribute: " + error);
            await attachShot(this.page, "lang-attr-unreadable", "page");
            return null;
        }
    }



	// ---- convenience methods ----
    public async clickEnter(locator:Locator):Promise<void> {
        console.log("clickEnter(" + locator + ")");

        if (locator != null) {
            await locator.press('Enter');
            console.log("Sent ENTER to " + locator);
        } else {
            console.warn("clickEnter - element not found: " + locator);
        }
    }












	/** Row-count override for the language-driven tests (runconfig.json: runForAllLanguages / languageCount). */
	public languageCountToRun(fullRowCount :number):number {
		const isCron:boolean = RunConfig.isCron();
		const suffix:string = RunConfig.keySuffix();

		const runForAllLanguages:boolean = RunConfig.getBoolean("runForAllLanguages" + suffix, false);
		const languageCount:number = RunConfig.getInt("languageCount" + suffix);
		this.requireCountOfAtLeastOne(runForAllLanguages, "languageCount" + suffix, languageCount);

		return this.resolveIterationCount(isCron, runForAllLanguages, languageCount, fullRowCount);
	}

	/** Row-count override for the location-driven tests (runconfig.json: runForAllLocations / locationCount). */
	public locationCountToRun(fullRowCount:number):number {
		const isCron:boolean = RunConfig.isCron();
		const suffix:string = RunConfig.keySuffix();

		const runForAllLocations:boolean = RunConfig.getBoolean("runForAllLocations" + suffix, false);
		const locationCount:number = RunConfig.getInt("locationCount" + suffix);
		this.requireCountOfAtLeastOne(runForAllLocations, "locationCount" + suffix, locationCount);

		return this.resolveIterationCount(isCron, runForAllLocations, locationCount, fullRowCount);
	}

	/**
	 * Which rows of the location list one country test checks: [start, end).
	 * The list is split at its real middle (ceil(total / 2), the same split the test names use). The first half starts at row 0,
	 * the second half starts at the middle, so a small count (a push run checks 10) still takes locations from BOTH halves of the list.
	 * With count == total this gives the whole list: first half 0 to middle, second half middle to the end.
	 */
	public locationRange(half:"first"|"second", count:number, total:number):[number, number] {
		const middle:number = Math.ceil(total / 2);
		const firstHalfCount:number = Math.ceil(count / 2);
		if (half === "first") {
			return [0, Math.min(firstHalfCount, middle)];
		}
		return [middle, Math.min(middle + (count - firstHalfCount), total)];
	}

	/** A count below 1 would make the loop run zero times and the test pass having checked nothing, so it stops the test. Not needed when "run for all" is on (the count is ignored then). */
	private requireCountOfAtLeastOne(runForAll:boolean, key:string, count:number):void {
		if (!runForAll && count < 1) {
			throw new Error("Run setting \"" + key + "\" must be 1 or more but is \"" + count + "\" (runForAll is off)");
		}
	}

	/**
	 * Applies the "run for all" override toggle to an already-resolved count. The caller
	 * fetches and names its own isCron/runForAll/override values so it's clear at each call
	 * site exactly which runconfig.json keys were read.
	 */
	private resolveIterationCount(isCron:boolean, runForAll:boolean, overrideCount:number, fullRowCount:number):number {
		console.log("[" + this.testName() + "] Execution is "
				+ (isCron ? "scheduled type /CRON Job on CI" : "Not CRON Job")
				+ " Hence referring to " + (isCron ? "CI" : "normal") + " keys from runconfig.json");

		if (runForAll) {
			console.log("[" + this.testName() + "] Run for all is on, row count is == " + fullRowCount);
			return fullRowCount;
		}

		console.log("[" + this.testName() + "] Row count is == " + overrideCount);
		return overrideCount;
	}

}

export default GenericUtility;
