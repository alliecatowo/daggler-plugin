import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { createDesignServer } from "../preview-design.mjs";

export async function runDesignSession(fn, { contextOptions } = {}) {
  const server = createDesignServer();
  const browser = await chromium.launch();
  const pageErrors = [];
  let page;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    const url = `http://127.0.0.1:${address.port}`;
    const context = contextOptions
      ? await browser.newContext(contextOptions)
      : undefined;
    page = context ? await context.newPage() : await browser.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await fn({ url, server, browser, page, context, pageErrors });
    assert.deepEqual(
      pageErrors,
      [],
      `Unexpected page errors: ${pageErrors.join("; ")}`,
    );
  } finally {
    try {
      await browser.close();
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  }
}
