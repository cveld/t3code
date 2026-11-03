/** Mods never make network calls themselves; `t3.fetch` goes through the host. */
export const MOD_CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

export const MOD_SANDBOX = "allow-scripts";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${MOD_CONTENT_SECURITY_POLICY}">`;
const LEADING_DOCTYPE = /^(?:﻿|\s)*<!doctype[^>]*>/i;

/**
 * The policy goes in front of everything the mod wrote, so nothing in its markup (a comment that
 * mentions `<head>`, say) can swallow it. The parser puts a leading meta into the implied head.
 * A doctype stays first, since a meta before it would switch the page to quirks mode.
 */
export function buildModDocument(html: string): string {
  const doctype = LEADING_DOCTYPE.exec(html)?.[0];
  return doctype === undefined
    ? `${CSP_META}${html}`
    : `<!doctype html>${CSP_META}${html.slice(doctype.length)}`;
}
