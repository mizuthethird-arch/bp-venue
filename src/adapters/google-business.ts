import type { BusinessListing } from '../ports/business-listing.js';

const TIMEOUT_MS = 5000;

/** Saves the hours with the Business Information API; url ends in the location. */
export function createGoogleBusiness({ url, token }: { url: string; token: string }): BusinessListing {
  return {
    async saveHours(hours) {
      const response = await fetch(`${url}?updateMask=regularHours,specialHours`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(hours),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`google_${String(response.status)}`);
    },
  };
}
