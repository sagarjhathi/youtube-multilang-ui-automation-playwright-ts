// eld's package.json only allows 'import', which Playwright's loader cannot resolve for 'eld/large',
// so the large database is imported by path. The package has no types for this path, so reuse the ones from 'eld'.
import type { eld as EldType } from 'eld';
// @ts-ignore
import { eld as eldLarge } from '../node_modules/eld/src/entries/static.large.js';

const eld: typeof EldType = eldLarge;

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });

// eld has no model for Afrikaans (af), Bahasa Indonesia (id) and Bosnian (bs): it labels them as a close relative instead
// (af -> nl, id -> ms, bs -> hr). Afrikaans and Bahasa Indonesia have "Detection Skipped" in languages.json; Bosanski is expected as Croatian.

/** ISO code -> English language name ('de' -> 'German'). Empty/unknown code -> 'unknown'. */
function getLanguageName(code: string): string {
  if (!code) return 'unknown';
  try {
    return languageNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Detects the language of the text. Returns the ISO code, or '' if eld cannot decide. */
function detectLanguageCode(text: string): string {
  return eld.detect(text).language;
}

// ---- All-in-one detection: null/empty check, trim, retry on cleaned text, never throws ----

/**
 * Detects the language of the text and returns its English name ('German').
 * - null / empty / whitespace-only text -> 'Unknown'
 * - if eld cannot decide, retries once with numbers and symbols removed
 * - still undecided -> 'Unknown'
 * - any unexpected error -> 'Unknown, error msg is <message>'
 */
export function detectLanguage(text: string | null | undefined): string {
  try {
    if (text == null || text.trim() === '') {
      console.debug('detectLanguage called with empty text.');
      return 'Unknown';
    }

    const cleanText = text.trim();

    // First attempt
    let code = detectLanguageCode(cleanText);

    // Retry with only letters, marks (needed for Hindi, Tamil, etc.) and spaces
    if (!code) {
      console.debug('First detection failed. Retrying with sanitized text...');
      const sanitized = cleanText.replace(/[^\p{L}\p{M}\s]/gu, '').trim();
      if (sanitized) code = detectLanguageCode(sanitized);
    }

    if (!code) {
      console.debug(`Language still not detected after retry: ${cleanText}`);
      return 'Unknown';
    }

    const name = getLanguageName(code);
    console.info(
      '\n========== LANGUAGE DETECTION ==========\n' +
        `Detected Language : ${name}\n` +
        `Input Text        : ${cleanText}\n` +
        '========================================'
    );
    return name;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`Language detection failed: ${message}`);
    return `Unknown, error msg is ${message}`;
  }
}
