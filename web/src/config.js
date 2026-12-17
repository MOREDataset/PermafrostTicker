// Who stands behind the site, as the footers and the About box show it. Edit the wording here only.
// Institutional names and logos (for example ERDC-CRREL or USACE as a sponsor) appear only once the
// project has written permission to use them: until then leave `sponsor` null. Do not add the
// "official website of the United States government" banner: it is only for .gov and .mil sites.
import { esc } from "./lib/escape.js";

export const ATTRIBUTION = {
  project: "GEOTITAN",
  network: "University of North Dakota (UND) Alaska Permafrost Network",
  siting: "stations sited along the Dalton Highway with the Alaska Department of Transportation & Public Facilities (DOT&PF)",
  // e.g. { name: "U.S. Army ERDC Cold Regions Research and Engineering Laboratory (CRREL)", url: "https://www.erdc.usace.army.mil/Locations/CRREL/" }
  sponsor: null,
  status: "Research preview",
  disclaimer:
    "Not an official U.S. Government website. Data are provisional and change as the stations report; check values against the cited sources, and have them reviewed by an engineer, before using them in design.",
  accessibility: {
    target: "WCAG 2.1 Level AA, the standard behind Section 508",
    contact: "https://github.com/MOREDataset/PermafrostTicker/issues",
  },
};

/** Footer lines: who, status and disclaimer, accessibility contact. */
export function footerHtml() {
  const a = ATTRIBUTION;
  const sponsor = a.sponsor ? ` Sponsored by <a href="${esc(a.sponsor.url)}" target="_blank" rel="noopener">${esc(a.sponsor.name)}</a>.` : "";
  return `<p><b>${esc(a.project)}</b> · ${esc(a.status)}. Station data: ${esc(a.network)}, ${esc(a.siting)}.${sponsor}</p>
    <p>${esc(a.disclaimer)}</p>
    <p>Accessibility: built to ${esc(a.accessibility.target)}. <a href="${esc(a.accessibility.contact)}" target="_blank" rel="noopener">Report a problem or ask for data in another format ↗</a></p>`;
}
