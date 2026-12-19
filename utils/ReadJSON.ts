import * as fs from 'fs';

// One row of each data file. The column names are the ones in the JSON, so a misspelt column in a test is a compile error.
export type LanguageRow = { "Language": string; "Expected Language": string; "Expected Attribute": string; "Detection Skipped": boolean };
// "Expected Text New Layout" is only in the expanded file (the second side menu YouTube shows, with a "More" group); the collapsed file has no such column.
export type SideMenuRow = { "Language": string; "Expected Text": string; "Expected Text New Layout"?: string; "Alternatives"?: { [placeholder: string]: string[] } };
export type SearchFilterRow = { "Language": string; "Expected Text": string };
export type CountryRow = { "Country Name": string; "Country Code": string };

export function readJson<Row = any>(fileName: string): Row[] {
  return JSON.parse(fs.readFileSync('data/' + fileName, 'utf-8'));
}

/**
 * Reads a data file once and indexes its rows by a name column ("Language" unless another column is given), so a test finds the expected
 * data of a language by its name and not by its position in the file. Two rows with the same name stop the test at once;
 * get() of a name that has no row throws an error that names the file.
 */
export function readJsonByName<Row = any>(fileName: string, key: string = "Language") {
  const byName = new Map<string, Row>();
  for (const row of readJson<any>(fileName)) {
    if (byName.has(row[key])) {
      throw new Error("Two rows for " + row[key] + " in " + fileName);
    }
    byName.set(row[key], row);
  }
  return {
    get(name: string): Row {
      const row = byName.get(name);
      if (!row) {
        throw new Error("No row for " + name + " in " + fileName);
      }
      return row;
    },
  };
}
