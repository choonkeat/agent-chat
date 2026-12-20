// @ts-check
// Close a test's browser context AND the CDP connection it came from.
//
// Why: every spec opens its own connection with connectOverCDP, and closing
// only the context leaves that connection open for the life of the worker.
// Each leftover slows down pages that send large request bodies: a 5 MB upload
// piece that takes 1s with no leftovers takes about 10s with 30 of them
// (measured 2026-12-19). That failed chunk-upload.spec.cjs in every full run,
// and passed on retry only because a failure starts a fresh worker.
//
// On a connectOverCDP browser, close() disconnects; the shared Chrome itself
// keeps running.

/** @param {import('@playwright/test').BrowserContext | null | undefined} context */
async function closeContext(context) {
  if (!context) return;
  const browser = context.browser();
  await context.close().catch(() => {});
  await browser?.close().catch(() => {});
}

module.exports = { closeContext };
