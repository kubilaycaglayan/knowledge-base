import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { after, before, beforeEach, describe, it as nodeIt } from "node:test";
import { chromium, webkit } from "playwright";
import { openSignInModal } from "./auth-helpers.mjs";
import AxeBuilder from "@axe-core/playwright";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scrubPlaywrightTrace } from "./browser-failure-artifacts.mjs";

const baseUrl = process.env.BOARD_E2E_BASE_URL;
const email = process.env.BOARD_E2E_EMAIL;
const password = process.env.BOARD_E2E_PASSWORD;
if (!baseUrl || !email || !password) throw new Error("BOARD_E2E_BASE_URL, BOARD_E2E_EMAIL, and BOARD_E2E_PASSWORD are required");

let browser;
let page;
const browserType = process.env.BROWSER_ENGINE === "webkit" ? webkit : chromium;
const iphoneProfile = process.env.BROWSER_PROFILE === "iphone";
let activeBoardName;
const consoleLog = [];
const artifactDir = process.env.BOARD_E2E_ARTIFACT_DIR
  ? resolve(fileURLToPath(new URL("../../", import.meta.url)), process.env.BOARD_E2E_ARTIFACT_DIR)
  : undefined;
let artifactSequence = 0;
function it(name, run) {
  nodeIt(name, async (testContext) => {
    const context = page?.context();
    if (artifactDir && context) await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    let traceSaved = false;
    try {
      await run(testContext);
    } catch (error) {
      if (artifactDir && context) {
        mkdirSync(artifactDir, { recursive: true });
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 72);
        const stem = `${String(++artifactSequence).padStart(2, "0")}-${slug}`;
        const tracePath = join(artifactDir, `${stem}.zip`);
        try {
          await page.screenshot({ path: join(artifactDir, `${stem}.png`), fullPage: true });
        } catch {
          // The page may have closed during the failing case; still retain the trace.
        }
        await context.tracing.stop({ path: tracePath });
        traceSaved = true;
        try {
          scrubPlaywrightTrace(tracePath);
        } catch (scrubError) {
          rmSync(tracePath, { force: true });
          throw new Error("Playwright trace scrub failed; the unsanitized trace was removed.", { cause: scrubError });
        }
        writeFileSync(join(artifactDir, `${stem}.json`), JSON.stringify({
          test: name,
          commit: process.env.GITHUB_SHA || "recorded by the run report",
          url: page?.url() || "unavailable",
          failure: String(error?.stack || error),
          console: consoleLog.slice(-20),
          capturedAt: new Date().toISOString(),
        }, null, 2));
      }
      throw error;
    } finally {
      if (artifactDir && context && !traceSaved) await context.tracing.stop();
    }
  });
}
const isoDate = (value) => value.toISOString().slice(0, 10);
const timelineStart = isoDate(new Date());
const timelineEnd = isoDate(new Date(Date.now() + 2 * 86_400_000));

before(async () => {
  browser = await browserType.launch({
    executablePath: process.env.BROWSER_PATH || undefined,
    headless: process.env.BROWSER_HEADLESS !== "false",
  });
  const context = await browser.newContext({
    viewport: iphoneProfile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    ...(iphoneProfile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(10000);
  page = await context.newPage();
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") consoleLog.push(`${message.type()}: ${message.text()}`); });
  page.on("pageerror", (pageError) => consoleLog.push(`pageerror: ${pageError.message}`));
  await page.goto(`${baseUrl}/`);
  await openSignInModal(page);
  await page.getByRole("button", { name: /New here\? Create an account/ }).click();
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password", exact: true }).fill(password);
  await page.getByRole("textbox", { name: "Confirm password" }).fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.waitForFunction(() => Boolean(localStorage.getItem("know_token")));
  await page.goto(`${baseUrl}/board`);
  await page.reload();
  await page.getByRole("heading", { name: "Boards" }).waitFor();
});

const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Boards are tabs, so a tab is addressed by its exact visible name.
const boardTab = (name, target = page) => target.locator(".board-tab").filter({ hasText: new RegExp(`^${escapeRe(name)}$`) });
const selectedTab = (target = page) => target.locator(".board-tab.selected");
const currentBoardId = (target = page) => new URL(target.url()).searchParams.get("board");
async function api(target, method, path, body) {
  return target.evaluate(async ({ method, path, body }) => {
    const response = await fetch(`/api/v1${path}`, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("know_token")}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}`);
    if (response.status === 204) return null;
    return response.json();
  }, { method, path, body });
}

// "Loading board…" is on screen while the store swaps boards; waiting it out
// keeps the next action from racing a half-loaded column set.
const boardSettled = () => page.waitForFunction(() => !/Loading board/.test(document.querySelector(".board-empty")?.textContent || ""));

// The app's time tracker is fixed to the bottom of the viewport, and it remounts
// when a focused field blurs. A control scrolled to the very bottom edge can
// therefore receive the tracker instead of the click, so centre it first.
async function clickCentered(locator) {
  await locator.evaluate((element) => element.scrollIntoView({ block: "center", inline: "center" }));
  await locator.click();
}

// The view switch and the Manage boards gear sit in the board menu on phones.
async function boardAction(name) {
  const direct = page.getByRole("button", { name, exact: true });
  if (await direct.isVisible().catch(() => false)) return clickCentered(direct);
  await clickCentered(page.locator("button.board-tab-more"));
  await page.locator('.board-more-menu [role^="menuitem"]', { hasText: new RegExp(`^${name}`) }).click();
}

// Board settings open from the board's name in the Boards dialog behind the single gear.
async function openSettingsFor(name) {
  await boardAction("Manage boards");
  await page.getByRole("dialog", { name: "Boards" }).getByRole("button", { name, exact: true }).click();
}

// Every board name on the page: the visible tabs plus the More menu's items.
async function listedBoardNames() {
  const tabs = (await page.locator(".board-tabs .board-tab:not(.empty)").allInnerTexts()).map((name) => name.trim());
  const more = page.getByRole("button", { name: /^More boards/ });
  if (!(await more.count())) return tabs;
  await clickCentered(more);
  const menu = page.getByRole("menu", { name: "More boards" });
  const hidden = (await menu.getByRole("menuitem").allInnerTexts()).map((name) => name.trim());
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  return [...tabs, ...hidden];
}

// Tabs only switch boards, so clicking the open board's tab is skipped. Boards
// that do not fit in the tab bar are picked from the More menu.
async function clickBoardTab(name) {
  if (!(await selectedTab().filter({ hasText: new RegExp(`^${escapeRe(name)}$`) }).count())) {
    if (await boardTab(name).count()) await clickCentered(boardTab(name).first());
    else {
      await clickCentered(page.getByRole("button", { name: /^More boards/ }));
      await page.getByRole("menu", { name: "More boards" }).getByRole("menuitem", { name, exact: true }).click();
    }
    await selectedTab().filter({ hasText: new RegExp(`^${escapeRe(name)}$`) }).waitFor();
  }
  activeBoardName = name;
}

// `settle: false` for the delayed-response test, which switches boards on
// purpose while a board load is still pending.
async function selectBoard(name, { settle = true } = {}) {
  await clickBoardTab(name);
  if (settle) await boardSettled();
}

// Cards are added with the first column's header ＋, which creates a blank card
// and opens its editor; a title is then saved from the editor.
const clickAddCard = () => clickCentered(page.locator(".kanban-column").first().locator(".column-tools .add-card"));
async function submitCard(title) {
  await clickAddCard();
  const editor = page.locator(".card-editor");
  await editor.waitFor();
  if (title) await page.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  await closeCard();
}

// The editor saves itself; closing it flushes the pending save first.
async function closeCard(target = page) {
  await target.getByRole("button", { name: "Close card" }).click();
  await target.locator(".card-editor").waitFor({ state: "detached" });
}

// Picks an inclusive range in the editor's date-range picker, paging months as needed.
async function pickCardDates(start, end) {
  await page.getByRole("textbox", { name: "Card dates" }).click();
  for (const date of [start, end]) {
    const cell = page.locator(`.dp__menu [data-test-id="dp-${date}"]`).first();
    for (let step = 0; step < 24 && !(await cell.count()); step += 1) {
      const shown = (await page.locator(".dp__menu .dp__calendar_item").nth(15).getAttribute("data-test-id")).slice(3, 10);
      await page.locator(".dp__menu").getByRole("button", { name: date.slice(0, 7) > shown ? "Next month" : "Previous month" }).click();
    }
    await cell.click();
    if (start === end) break;
  }
  // Picking dates never closes the picker; OK confirms them.
  await page.locator(".dp__menu").getByRole("button", { name: "OK" }).click();
  await page.locator(".dp__menu").waitFor({ state: "detached" });
}

// Reports what the board is actually showing when a card fails to appear,
// instead of a bare locator timeout.
async function addCard(title) {
  let posted = null;
  const postSeen = page
    .waitForResponse((response) => /\/api\/v1\/boards\/[^/]+\/cards$/.test(new URL(response.url()).pathname) && response.request().method() === "POST", { timeout: 8000 })
    .then((response) => { posted = `${response.status()}`; })
    .catch(() => { posted = "no POST sent"; });
  await submitCard(title);
  await postSeen;
  try {
    await (title ? page.getByRole("heading", { name: title }) : page.locator('.board-card[aria-label="Untitled card"]').first()).waitFor();
  } catch (cause) {
    const state = await page.evaluate(() => ({
      url: location.href,
      error: document.querySelector(".board-error")?.textContent || "",
      columns: document.querySelectorAll(".kanban-column").length,
      cards: document.querySelectorAll(".board-card h3").length,
      editorOpen: Boolean(document.querySelector(".card-editor")),
    }));
    throw new Error(`Card "${title}" never appeared (POST: ${posted}). Page: ${JSON.stringify(state)}. Console: ${JSON.stringify(consoleLog.slice(-5))}`, { cause });
  }
  await page.reload();
  await boardSettled();
  if (title) await page.getByRole("heading", { name: title, exact: true }).waitFor();
  else await page.locator('.board-card[aria-label="Untitled card"]').first().waitFor();
}

// Seeds cards straight over the API so pagination tests stay fast.
async function seedCards(boardId, count, prefix, priority = "MEDIUM", statusId) {
  await page.evaluate(async ({ boardId: id, count: total, prefix: label, priority: level, statusId: targetStatusId }) => {
    const token = localStorage.getItem("know_token");
    for (let index = 0; index < total; index += 1) {
      const response = await fetch(`/api/v1/boards/${id}/cards`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ title: `${label} card ${index}`, body: "{}", priority: level, ...(targetStatusId ? { statusId: targetStatusId } : {}) }),
      });
      if (!response.ok) throw new Error(`Seeding ${label} card ${index} failed with ${response.status}`);
    }
  }, { boardId, count, prefix, priority, statusId });
}

// Boards are created from the Boards dialog's Add board button; the New board
// dialog closes only once the store has created and loaded the new board.
async function createBoard(name) {
  const previousBoardId = currentBoardId();
  await boardAction("Manage boards");
  await page.getByRole("dialog", { name: "Boards" }).getByRole("button", { name: "Add board" }).click();
  const dialog = page.getByRole("dialog", { name: "New board" });
  const field = dialog.getByRole("textbox", { name: "New board name" });
  await field.fill(name);
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/v1/boards") && response.request().method() === "POST" && response.status() === 201),
    field.press("Enter"),
  ]);
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction((previousId) => {
    const selectedId = new URL(location.href).searchParams.get("board");
    return selectedId !== null && selectedId !== previousId;
  }, previousBoardId);
  await boardSettled();
  activeBoardName = name;
  const createdBoardId = currentBoardId();
  await page.reload();
  await boardSettled();
  assert.equal(currentBoardId(), createdBoardId, "the newly created Board remains selected after a fresh page read");
  await selectedTab().filter({ hasText: new RegExp(`^${escapeRe(name)}$`) }).waitFor();
}

// Most cases need a fresh board as fixture data, not a second test of the
// board-creation dialog. Seed it through the authenticated API and select its
// route so setup remains stable after the visible tabs overflow into More.
async function seedSelectedBoard(name) {
  const created = await page.evaluate(async (boardName) => {
    const response = await fetch("/api/v1/boards", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("know_token")}` },
      body: JSON.stringify({ name: boardName }),
    });
    if (!response.ok) throw new Error(`Creating board fixture failed with ${response.status}`);
    return response.json();
  }, name);
  await page.goto(`${baseUrl}/board?board=${encodeURIComponent(created.id)}`);
  await page.getByRole("heading", { name: "Boards" }).waitFor();
  await page.waitForFunction((id) => new URL(location.href).searchParams.get("board") === id, created.id);
  await boardSettled();
  activeBoardName = name;
}

beforeEach(async () => {
  await page.setViewportSize(iphoneProfile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.goto(`${baseUrl}/board`);
  await page.getByRole("heading", { name: "Boards" }).waitFor();
  await seedSelectedBoard(`Board E2E ${Date.now()}`);
});

after(async () => { await browser?.close(); });

describe("board real-stack acceptance", () => {
  it("creates two boards, switches them, and keeps route state", async () => {
    const firstBoard = activeBoardName;
    const secondBoard = `${firstBoard} Second`;
    await createBoard(secondBoard);
    const secondId = currentBoardId();
    await selectBoard(firstBoard);
    const firstId = currentBoardId();
    assert.equal(firstId !== null, true);
    assert.notEqual(firstId, secondId, "switching tabs must change the board route state");
    assert.equal(await selectedTab().textContent(), firstBoard);
  });

  it("does not let a delayed board response replace the newly selected board", async () => {
    const firstBoard = activeBoardName;
    const firstId = currentBoardId();
    const secondBoard = `${firstBoard} Delayed response ${Date.now()}`;
    await createBoard(secondBoard);
    const secondId = currentBoardId();
    await addCard("Second board card");
    // Rebuild the store after fixture creation so the first board is not served
    // from the warm view cache when selected below.
    await page.reload();
    await boardSettled();

    let releaseFirstPage;
    let reportFirstPageHeld;
    const firstPageReleased = new Promise((resolve) => { releaseFirstPage = resolve; });
    const firstPageHeld = new Promise((resolve) => { reportFirstPageHeld = resolve; });
    let held = false;
    const heldPattern = "**/api/v1/boards/*/statuses";
    await page.route(heldPattern, async (route) => {
      const requestUrl = new URL(route.request().url());
      if (requestUrl.pathname !== `/api/v1/boards/${firstId}/statuses`) {
        await route.continue();
        return;
      }
      if (!held) {
        held = true;
        reportFirstPageHeld();
        await firstPageReleased;
      }
      // The route may already be unhandled/handled by the time the hold is
      // released, and an unhandled rejection here fails the whole suite.
      await route.continue().catch(() => undefined);
    });
    try {
      await selectBoard(firstBoard, { settle: false });
      await Promise.race([
        firstPageHeld,
        page.waitForTimeout(5000).then(() => assert.fail(`No status request was held for board ${firstId}`)),
      ]);
      await selectBoard(secondBoard, { settle: false });
      await page.getByRole("heading", { name: "Second board card" }).waitFor();
      assert.equal(currentBoardId(), secondId);
      assert.equal(await page.getByRole("heading", { name: "Second board card" }).count() >= 1, true);
    } finally {
      // Release and unroute even on failure: a still-held page request leaves
      // loadBoard() pending forever and hangs every later test on this page.
      releaseFirstPage();
      await page.unroute(heldPattern);
    }
  });

  it("retries a failed card page with the same cursor and without duplicate cards", async () => {
    const boardId = currentBoardId();
    const prefix = `Retry page ${Date.now()}`;
    const statusId = await page.evaluate(async (id) => {
      const response = await fetch(`/api/v1/boards/${id}/statuses`, { headers: { Authorization: `Bearer ${localStorage.getItem("know_token")}` } });
      if (!response.ok) throw new Error(`Loading board statuses failed with ${response.status}`);
      return (await response.json())[0].id;
    }, boardId);
    await seedCards(boardId, 35, prefix, "MEDIUM", statusId);

    const firstPageData = await page.evaluate(async ({ id, statusId: selectedStatus }) => {
      const response = await fetch(`/api/v1/boards/${id}/cards/page?statusId=${selectedStatus}&cursor=-1&limit=20`, { headers: { Authorization: `Bearer ${localStorage.getItem("know_token")}` } });
      if (!response.ok) throw new Error(`Loading first card page failed with ${response.status}`);
      return response.json();
    }, { id: boardId, statusId });
    assert.notEqual(firstPageData.nextCursor, null, "fixture must have a second page");
    await page.reload();
    await boardSettled();
    const firstPageTitles = firstPageData.items.map((card) => card.title);
    await page.getByRole("heading", { name: firstPageTitles[0], exact: true }).waitFor();
    const retryUrls = [];
    const pageRequest = "**/api/v1/boards/*/cards/page**";
    let failedOnce = false;
    await page.route(pageRequest, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      retryUrls.push(route.request().url());
      if (!failedOnce) {
        failedOnce = true;
        await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
        return;
      }
      await route.continue();
    });

    const sentinel = page.locator(".load-more-sentinel").first();
    await sentinel.scrollIntoViewIfNeeded();
    const retry = page.getByRole("button", { name: "Retry loading cards" });
    await retry.waitFor();
    assert.equal(await page.getByRole("alert").filter({ hasText: "Unable to load more cards" }).count(), 1);
    await retry.focus();
    assert.equal(await retry.evaluate((element) => element === document.activeElement), true, "retry must be keyboard reachable");
    await retry.press("Enter");

    await page.getByRole("heading", { name: `${prefix} card 34` }).waitFor();
    assert.equal(retryUrls.length, 2, "one failed page request should be followed by exactly one retry");
    assert.equal(new URL(retryUrls[0]).searchParams.get("cursor"), new URL(retryUrls[1]).searchParams.get("cursor"), "retry should use the failed cursor");
    for (const title of firstPageTitles) {
      assert.equal(await page.getByRole("heading", { name: title, exact: true }).count(), 1, `${title} should appear once`);
    }
    assert.equal(await page.getByRole("heading", { name: `${prefix} card 34`, exact: true }).count(), 1);
    assert.equal(await retry.count(), 0, "successful retry removes the recovery action");
    await page.unroute(pageRequest);
  });

  it("preserves a card draft through a failed save and retries against the latest server version", async () => {
    await addCard("Card before retry");
    const boardId = currentBoardId();
    const cardElement = page.locator(".board-card", { hasText: "Card before retry" });
    const cardId = (await cardElement.getAttribute("id")).replace("board-card-", "");
    await cardElement.click();
    const title = page.getByRole("textbox", { name: "Title", exact: true });
    const draft = "My retried card draft";
    const retryUrl = `**/api/v1/boards/${boardId}/cards/${cardId}`;
    const writeStatuses = [];
    let failedFirstWrite = false;
    const recordResponse = (response) => {
      if (response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith(`/cards/${cardId}`)) writeStatuses.push(response.status());
    };
    page.on("response", recordResponse);
    await page.route(retryUrl, async (route) => {
      if (route.request().method() !== "PUT" || failedFirstWrite) return route.continue();
      failedFirstWrite = true;
      await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    });
    const otherPage = await page.context().newPage();
    try {
      await title.fill(draft);
      const initialError = page.getByRole("alert").filter({ hasText: "Could not save card. Your edits are kept." });
      await initialError.waitFor();
      assert.equal(await title.inputValue(), draft, "a failed save must preserve the title draft");

      const acceptReloadWarning = (dialog) => void dialog.accept();
      page.once("dialog", acceptReloadWarning);
      try {
        await page.reload();
      } finally {
        page.off("dialog", acceptReloadWarning);
      }
      await page.getByRole("heading", { name: "Card before retry", exact: true }).waitFor();
      assert.equal(await title.inputValue(), "Card before retry", "a reload after the rejected save must show the persisted server value");

      await otherPage.goto(`${baseUrl}/board?board=${boardId}`);
      await otherPage.getByRole("heading", { name: "Boards" }).waitFor();
      const latestBeforeExternalEdit = await api(otherPage, "GET", `/boards/${boardId}/cards/${cardId}`);
      await api(otherPage, "PUT", `/boards/${boardId}/cards/${cardId}`, {
        title: "Changed in another window",
        body: latestBeforeExternalEdit.body,
        priority: latestBeforeExternalEdit.priority,
        startDate: latestBeforeExternalEdit.startDate,
        dueDate: latestBeforeExternalEdit.dueDate,
        pathIds: latestBeforeExternalEdit.pathIds,
        labelIds: latestBeforeExternalEdit.labelIds,
        expectedUpdatedAt: latestBeforeExternalEdit.updatedAt,
      });

      const conflict = page.getByRole("alert").filter({ hasText: "This card changed elsewhere. Retry to save your version." });
      await title.fill(draft);
      await conflict.waitFor();
      assert.equal(await title.inputValue(), draft, "a conflict refresh must not replace the user's draft");
      const refreshed = await api(otherPage, "GET", `/boards/${boardId}/cards/${cardId}`);
      assert.equal(refreshed.title, "Changed in another window", "the retry conflict must preserve current server state");

      const successfulRetry = page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith(`/cards/${cardId}`) && response.request().method() === "PUT" && response.status() === 200,
      );
      await conflict.getByRole("button", { name: "Retry" }).press("Enter");
      await successfulRetry;
      await page.getByRole("heading", { name: draft, exact: true }).waitFor();
      assert.deepEqual(writeStatuses, [503, 409, 200], "the draft is retried once after the current version is refreshed");
      assert.equal((await api(otherPage, "GET", `/boards/${boardId}/cards/${cardId}`)).title, draft);
      await otherPage.reload();
      await otherPage.getByRole("heading", { name: draft, exact: true }).waitFor();
      await conflict.waitFor({ state: "detached" });
    } finally {
      page.off("response", recordResponse);
      await page.unroute(retryUrl);
      await otherPage.close();
    }
  });

  it("protects a card from a stale concurrent tab write", async () => {
    const boardId = currentBoardId();
    await addCard("Concurrent card");

    const otherPage = await page.context().newPage();
    try {
      otherPage.setDefaultTimeout(10000);
      await otherPage.goto(`${baseUrl}/board?board=${boardId}`);
      await otherPage.getByRole("heading", { name: "Boards" }).waitFor();
      await otherPage.reload();
      await otherPage.getByRole("heading", { name: "Concurrent card" }).waitFor();

    await page.locator(".board-card", { hasText: "Concurrent card" }).click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("First tab wins");
    await closeCard();
    await page.getByRole("heading", { name: "First tab wins" }).waitFor();

    await otherPage.locator(".board-card", { hasText: "Concurrent card" }).click();
    await otherPage.getByRole("textbox", { name: "Title", exact: true }).fill("Stale second tab");
    await otherPage.getByRole("alert").filter({ hasText: "changed elsewhere" }).waitFor();
    assert.equal(await otherPage.getByRole("textbox", { name: "Title", exact: true }).inputValue(), "Stale second tab");
    } finally {
      await otherPage.close();
    }
  });

  it("creates a blank card and renders that card on the real Gantt timeline", async () => {
    await addCard("");
    await page.locator(".board-card").first().click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Real timeline card");
    await pickCardDates(timelineStart, timelineEnd);
    await closeCard();
    const viewChange = page.waitForURL(/view=gantt/);
    await boardAction("Gantt");
    await viewChange;
    // Let the view switch's own Gantt load settle so the listener below can
    // only match the request made by the reloaded page.
    await page.waitForLoadState("networkidle");
    const ganttRequest = page.waitForResponse((response) => response.url().includes("/gantt") && response.request().method() === "GET");
    await page.reload();
    const ganttResponse = await ganttRequest;
    assert.equal(ganttResponse.status(), 200, await ganttResponse.text());
    const ganttCards = await ganttResponse.json();
    assert.equal(ganttCards.some((card) => card.title === "Real timeline card"), true);
    await page.getByRole("heading", { name: "Timeline" }).waitFor();
    await page.locator(".timeline-bar", { hasText: "Real timeline card" }).waitFor();
    assert.equal(await page.locator(".timeline-bar", { hasText: "Real timeline card" }).count(), 1);
    // Exercise the same card PUT used by a timeline move against the real API.
    await page.setViewportSize({ width: 1440, height: 900 });
    const bar = page.locator(".timeline-bar", { hasText: "Real timeline card" });
    await bar.scrollIntoViewIfNeeded();
    const box = await bar.boundingBox();
    const track = await page.locator(".timeline-track").first().boundingBox();
    const dayCount = await page.locator(".timeline-days > span").count();
    const dateSave = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().includes("/cards/"));
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + track.width / dayCount, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    const saved = await dateSave;
    assert.equal(saved.status(), 200);
    const shifted = await saved.json();
    const nextDay = (date) => isoDate(new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000));
    assert.equal(shifted.startDate, nextDay(timelineStart));
    assert.equal(shifted.dueDate, nextDay(timelineEnd));
    await page.reload();
    await page.locator(".timeline-card").waitFor();
    assert.equal(await page.locator(".timeline-today-line").count(), 1);
    await page.setViewportSize({ width: 390, height: 844 });
  });

  it("passes Axe on the primary mobile board view", async () => {
    await boardAction("Kanban");
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));
  });

  it("does not display JSON objects in rendered card content", async () => {
    await addCard("Card with content");

    // Get all visible text
    const content = await page.textContent(".kanban");
    // Ensure no raw JSON objects appear in UI
    assert.equal(content.includes("{}"), false, "JSON object {} should not appear in rendered UI");
    assert.equal(content.includes('{"'), false, "Raw JSON should not appear in rendered UI");
  });

  it("provides error messages with dismissal capability", async () => {
    // beforeEach already leaves a fresh board open; force a real failure so the
    // error surface is exercised rather than skipped.
    await page.route("**/api/v1/boards/*/cards", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.continue()));
    try {
      await clickAddCard();
      const snackbar = page.locator(".app-snackbar").filter({ hasText: "Could not create card." });
      await snackbar.waitFor();
      const dismiss = snackbar.getByRole("button", { name: "Dismiss message" });
      assert.equal(await dismiss.count(), 1, "Error messages must carry a close button");
      await dismiss.click();
      await snackbar.waitFor({ state: "detached" });
    } finally {
      await page.unroute("**/api/v1/boards/*/cards");
    }
  });

  it("clears a standing error once the next action succeeds", async () => {
    await page.route("**/api/v1/boards/*/cards", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.continue()));
    try {
      await clickAddCard();
      await page.locator(".app-snackbar").filter({ hasText: "Could not create card." }).waitFor();
    } finally {
      await page.unroute("**/api/v1/boards/*/cards");
    }

    await addCard("Recovered card");
    await page.locator(".app-snackbar").filter({ hasText: "Could not create card." }).waitFor({ state: "detached" });
  });

  it("keeps Add board in the Boards dialog, not on the page", async () => {
    await page.goto(`${baseUrl}/board`);
    await page.getByRole("heading", { name: "Boards" }).waitFor();

    assert.equal(await page.locator('button[aria-label="Add board"]').count(), 0, "No Add board button on the page");
    await boardAction("Manage boards");
    const manager = page.getByRole("dialog", { name: "Boards" });
    assert.equal(await manager.getByRole("button", { name: "Add board" }).count(), 1, "Boards dialog offers Add board");
    await manager.getByRole("button", { name: "Close boards" }).click();
  });

  it("keeps the Kanban/Gantt switch in the board menu on phones", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}/board`);
    await page.getByRole("heading", { name: "Boards" }).waitFor();

    assert.equal(await page.locator(".view-switch").isVisible().catch(() => false), false, "No view switch row on phones");
    await clickCentered(page.locator("button.board-tab-more"));
    const radios = page.locator('.board-more-menu [role="menuitemradio"]');
    assert.deepEqual((await radios.allTextContents()).map((text) => text.trim()), ["Kanban", "Gantt"]);
    await page.keyboard.press("Escape");
  });

  it("renames the open board from its settings, never from a tab click", async () => {
    const renamed = `${activeBoardName} Renamed`;
    await clickCentered(selectedTab());
    assert.equal(await page.getByRole("textbox", { name: "Board name", exact: true }).count(), 0, "Clicking a tab must not start a rename");

    await openSettingsFor(activeBoardName);
    const settings = page.getByRole("dialog", { name: "Board settings" });
    const field = settings.getByRole("textbox", { name: "Name", exact: true });
    assert.equal(await field.inputValue(), activeBoardName, "The field starts from the current name");
    await field.fill(renamed);
    await Promise.all([
      page.waitForResponse((response) => /\/api\/v1\/boards\/[^/]+$/.test(new URL(response.url()).pathname) && response.request().method() === "PUT" && response.status() === 200),
      field.press("Enter"),
    ]);
    await settings.getByRole("button", { name: "Done", exact: true }).click();
    await selectedTab().filter({ hasText: new RegExp(`^${escapeRe(renamed)}$`) }).waitFor();
    activeBoardName = renamed;

    // The rename survives a reload, so it really reached the server.
    await page.reload();
    await selectedTab().filter({ hasText: new RegExp(`^${escapeRe(renamed)}$`) }).waitFor();
  });

  it("edits another board's settings from the Boards dialog without switching to it", async () => {
    const other = activeBoardName;
    await createBoard(`${other} Open`);
    const open = activeBoardName;
    await openSettingsFor(other);
    const settings = page.getByRole("dialog", { name: "Board settings" });
    await settings.getByRole("textbox", { name: "Status name Backlog" }).waitFor();
    assert.equal(await selectedTab().textContent(), open, "Opening settings must not switch boards");

    await settings.getByRole("textbox", { name: "New status name" }).fill("Other only");
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith("/statuses") && response.request().method() === "POST" && response.status() === 201),
      settings.getByRole("textbox", { name: "New status name" }).press("Enter"),
    ]);
    await settings.getByRole("textbox", { name: "Status name Other only" }).waitFor();
    await settings.getByRole("button", { name: "Done", exact: true }).click();
    assert.equal(await page.locator(".kanban-column h2", { hasText: "Other only" }).count(), 0, "The open board's columns are unchanged");

    await clickBoardTab(other);
    await boardSettled();
    await page.locator(".kanban-column").last().getByRole("heading", { name: "Other only" }).waitFor();
  });

  it("renames and adds statuses from the board settings dialog", async () => {
    const column = page.locator(".kanban-column").first();
    await column.waitFor();
    const original = (await column.locator("h2").textContent()).trim();
    assert.deepEqual(await column.locator("header button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))), [`Sort ${original}: unsorted`, `Add card to ${original}`], "Columns only offer sorting and adding a card");

    await openSettingsFor(activeBoardName);
    const settings = page.getByRole("dialog", { name: "Board settings" });
    await settings.waitFor();
    const field = settings.getByRole("textbox", { name: `Status name ${original}` });
    assert.equal(await field.inputValue(), original, "The field starts from the current name");

    const renamed = `${original} Ready`;
    await field.fill(renamed);
    await Promise.all([
      page.waitForResponse((response) => response.url().includes("/statuses/") && response.request().method() === "PUT" && response.status() === 200),
      field.press("Enter"),
    ]);
    await settings.getByRole("textbox", { name: "New status name" }).fill("Blocked");
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith("/statuses") && response.request().method() === "POST" && response.status() === 201),
      settings.getByRole("textbox", { name: "New status name" }).press("Enter"),
    ]);
    await settings.getByRole("button", { name: "Done", exact: true }).click();
    await column.getByRole("heading", { name: renamed }).waitFor();
    await page.locator(".kanban-column").last().getByRole("heading", { name: "Blocked" }).waitFor();

    await page.reload();
    await page.locator(".kanban-column").first().getByRole("heading", { name: renamed }).waitFor();
    await page.locator(".kanban-column").last().getByRole("heading", { name: "Blocked" }).waitFor();
  });

  it("sorts a column by priority on the server, past the first page, and keeps the sort", async () => {
    const boardId = currentBoardId();
    // Urgent cards sit after a full manual page, so only a server-side sort can surface them.
    await seedCards(boardId, 21, "Calm", "LOW");
    await seedCards(boardId, 2, "Fire", "URGENT");
    await page.reload();
    const column = page.locator(".kanban-column").first();
    await column.getByRole("heading", { name: "Calm card 0" }).waitFor();
    assert.equal(await column.getByRole("heading", { name: /^Fire card/ }).count(), 0, "Urgent cards start beyond the first manual page");

    const toggle = column.locator("button.column-sort");
    assert.match(await toggle.getAttribute("aria-label"), /: unsorted$/);
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith("/sort") && response.request().method() === "PUT" && response.status() === 200),
      toggle.click(),
    ]);
    await column.getByRole("heading", { name: "Fire card 0" }).waitFor();
    const firstTitles = async () => (await column.locator(".board-card h3").allTextContents()).slice(0, 3);
    assert.deepEqual(await firstTitles(), ["Fire card 0", "Fire card 1", "Calm card 0"]);
    assert.match(await toggle.getAttribute("aria-label"), /: priority first$/);

    await page.reload();
    await column.getByRole("heading", { name: "Fire card 0" }).waitFor();
    assert.deepEqual(await firstTitles(), ["Fire card 0", "Fire card 1", "Calm card 0"], "The sort is stored on the column");
    assert.match(await toggle.getAttribute("aria-label"), /: priority first$/);
  });

  it("lazy loads past the first page with a sentinel instead of a Load more button", async () => {
    // The page size is 20, so seed 25 cards over the API to reach a second page
    // without paying for 25 round trips through the form.
    const boardId = currentBoardId();
    await seedCards(boardId, 25, "Lazy");
    await page.reload();
    await page.getByRole("heading", { name: "Lazy card 0" }).waitFor();

    assert.equal(await page.getByText("Load more", { exact: false }).count(), 0, "Should not show a 'Load more' control");
    const sentinel = page.locator(".load-more-sentinel").first();
    await sentinel.waitFor({ state: "attached" });
    assert.equal(await sentinel.getAttribute("aria-hidden"), "true", "Lazy load sentinel should be aria-hidden");

    const column = page.locator(".kanban-column").first();
    assert.equal(await column.locator(".board-card").count(), 20, "The first page holds 20 cards");

    // Scrolling the sentinel into view is what loads the rest — no click needed.
    await sentinel.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelectorAll(".kanban-column")[0].querySelectorAll(".board-card").length === 25);
    assert.equal(await page.getByRole("heading", { name: "Lazy card 24" }).count(), 1);
  });

  it("offers path selection as a single-select dropdown, not a multiselect", async () => {
    await addCard("Card for path test");

    await page.locator(".board-card", { hasText: "Card for path test" }).click();
    await page.getByRole("dialog", { name: "Edit card" }).waitFor();

    const pathPicker = page.locator(".card-editor .card-path-picker");
    assert.equal(await pathPicker.count(), 1, "Paths must be picked from one dropdown");
    assert.equal(await pathPicker.evaluate((element) => element.classList.contains("v-select--multiple")), false, "The path dropdown must not be a multiselect");
    assert.equal(await page.locator("input[type='checkbox'][name='cardPaths']").count(), 0, "Paths must not be checkboxes");
    // "No path" is always offered so a card can be cleared of its path.
    await pathPicker.locator(".v-field").click();
    await page.locator(".card-path-menu .v-list-item", { hasText: /^No path$/ }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".card-path-menu").waitFor({ state: "detached" });

    await closeCard();
  });

  it("cards do not disappear when switching views or boards", async () => {
    const cardTitle = `Card persistence test ${Date.now()}`;
    await addCard(cardTitle);

    await boardAction("Gantt");
    await page.getByRole("heading", { name: "Timeline" }).waitFor();
    await boardAction("Kanban");
    await page.getByRole("heading", { name: cardTitle }).waitFor();

    // Switching away to another board and back must also keep the card.
    const origin = activeBoardName;
    await createBoard(`${origin} Sibling`);
    await selectBoard(origin);
    await page.getByRole("heading", { name: cardTitle }).waitFor();
    assert.equal(await page.getByRole("heading", { name: cardTitle }).count(), 1,
      "Card should persist across view and board switches");
  });

  it("creates new boards and preserves them in the board list", async () => {
    const boardName1 = `Test board ${Date.now()}-1`;
    const boardName2 = `Test board ${Date.now()}-2`;

    await createBoard(boardName1);
    await createBoard(boardName2);

    // Both boards stay available, as a tab or under More, and the newest one is open.
    await selectedTab().filter({ hasText: new RegExp(`^${escapeRe(boardName2)}$`) }).waitFor();
    let listed = await listedBoardNames();
    assert.equal(listed.filter((name) => name === boardName1).length, 1, "First board should stay in the board list");
    assert.equal(listed.filter((name) => name === boardName2).length, 1, "Second board should stay in the board list");
    assert.equal(await selectedTab().textContent(), boardName2);

    // The list survives a reload, so it comes from the server, not local state.
    await page.reload();
    await selectedTab().waitFor();
    listed = await listedBoardNames();
    assert.ok(listed.includes(boardName1) && listed.includes(boardName2));
  });

  it("archives a card from the board and restores it on the archive page", async () => {
    const boardId = currentBoardId();
    const cardTitle = `Archive round trip ${Date.now()}`;
    await addCard(cardTitle);

    await clickCentered(page.locator(".board-card", { hasText: cardTitle }));
    await page.getByRole("button", { name: "Archive card" }).click();
    await page.getByRole("alertdialog", { name: "Archive card?" }).waitFor();
    await clickCentered(page.getByRole("alertdialog").getByRole("button", { name: "Archive", exact: true }));
    try {
      await page.getByRole("heading", { name: cardTitle }).waitFor({ state: "detached" });
    } catch (cause) {
      const state = await page.evaluate(() => ({
        error: document.querySelector(".board-error")?.textContent || "",
        dialogOpen: Boolean(document.querySelector(".dialog-backdrop")),
        cards: document.querySelectorAll(".board-card h3").length,
      }));
      throw new Error(`Archiving "${cardTitle}" left it on the board. Page: ${JSON.stringify(state)}. Console: ${JSON.stringify(consoleLog.slice(-5))}`, { cause });
    }

    // The archive lives on its own page, reached from the end of the board.
    const footer = page.locator("footer.board-footer");
    await footer.scrollIntoViewIfNeeded();
    await clickCentered(footer.getByRole("link", { name: "Archived items" }));
    await page.waitForURL(/\/board\/archive/);
    await page.getByRole("heading", { name: "Archive", exact: true }).waitFor();
    assert.equal(currentBoardId(), boardId, "The archive page stays scoped to the board it came from");

    await page.getByRole("button", { name: `Restore ${cardTitle}` }).click();
    await page.getByRole("button", { name: `Restore ${cardTitle}` }).waitFor({ state: "detached" });

    await page.getByRole("link", { name: "Back to board" }).click();
    await page.waitForURL(/\/board\?/);
    await page.getByRole("heading", { name: cardTitle }).waitFor();
  });

  it("keeps archived listings off the board page itself", async () => {
    await page.getByRole("heading", { name: "Boards" }).waitFor();
    assert.equal(await page.locator(".archived-list").count(), 0, "Archived items belong on the archive page");
    for (const label of ["Show archived cards", "Show archived statuses", "Archived boards"]) {
      assert.equal(await page.getByRole("button", { name: label }).count(), 0, `"${label}" toggle should be gone`);
    }
    const footer = page.locator("footer.board-footer");
    assert.equal(await footer.count(), 1, "Archive controls sit in a footer at the end of the page");
    assert.equal(await footer.getByRole("link", { name: "Archived items" }).count(), 1);
    assert.equal(await footer.getByRole("button", { name: "Archive board" }).count(), 0, "Board archival lives in board settings");
  });

  it("keeps the archive footer clear of the fixed bottom tracker", async () => {
    await page.locator("footer.board-footer").waitFor();
    // A user reaches the last row by scrolling to the end of the page; a
    // footer that is only partly on screen would not be scrolled into view.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    // The app pins its time tracker to the bottom of the viewport, so the last
    // row of the page must still receive its own clicks.
    const covering = await page.evaluate(() => {
      const results = [];
      for (const control of document.querySelectorAll("footer.board-footer a, footer.board-footer button")) {
        const box = control.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (!control.contains(hit)) results.push(`${control.getAttribute("aria-label")} covered by ${hit?.className || hit?.tagName}`);
      }
      return results;
    });
    assert.deepEqual(covering, [], "Archive footer controls must not be covered");
  });

  it("passes Axe on the archive page", async () => {
    await page.goto(`${baseUrl}/board/archive`);
    await page.getByRole("heading", { name: "Archive", exact: true }).waitFor();
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));
  });

  // PB-29: every path owns a board on the real stack.
  // UP-04, UP-05
  it("remembers the Kanban width and theme on the server", async () => {
    const put = (body) => page.evaluate(async (payload) => (await fetch("/api/v1/preferences", { method: "PUT", headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("know_token")}` }, body: JSON.stringify(payload) })).json(), body);
    try {
      await put({ kanbanWide: true, theme: "dark" });
      // A new browser has no cache; the server's values must still apply.
      await page.evaluate(() => { localStorage.removeItem("board.kanbanWide"); localStorage.removeItem("knowledge-base-theme"); });
      await page.reload();
      await page.locator(".kanban-area.wide").waitFor({ state: "attached" });
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    } finally {
      await put({ kanbanWide: false, theme: "light" });
      await page.evaluate(() => { localStorage.removeItem("board.kanbanWide"); localStorage.setItem("knowledge-base-theme", "light"); });
    }
  });

  // CT-04, CT-05
  it("starts and stops a session from a path board card", async () => {
    const name = `Timer path ${Date.now()}`;
    const boardId = await page.evaluate(async (pathName) => {
      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("know_token")}` };
      const path = await (await fetch("/api/v1/paths", { method: "POST", headers, body: JSON.stringify({ name: pathName }) })).json();
      const board = (await (await fetch("/api/v1/boards", { headers })).json()).find((item) => item.pathId === path.id);
      // Card play buttons only show in the In Progress column (CT-06).
      const inProgress = (await (await fetch(`/api/v1/boards/${board.id}/statuses`, { headers })).json()).find((status) => status.name === "In Progress");
      await fetch(`/api/v1/boards/${board.id}/cards`, { method: "POST", headers, body: JSON.stringify({ title: "Timed card", statusId: inProgress.id }) });
      return board.id;
    }, name);
    await page.goto(`${baseUrl}/board?board=${boardId}`);
    const play = page.locator(".board-card").first().getByRole("button", { name: "Start a session for Timed card" });
    await play.waitFor();
    try {
      await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/timers" && response.request().method() === "POST" && response.ok()),
        play.click(),
      ]);
      await page.locator(".board-card-play").first().waitFor({ state: "hidden" });
      await page.locator(".floating-tracker-path", { hasText: name }).waitFor();
      assert.equal(await page.locator(".card-editor").count(), 0);
    } finally {
      const stop = page.getByRole("button", { name: "Stop timer" });
      if (await stop.count()) await stop.click();
    }
    await play.waitFor();
  });

  it("path boards: creates a tab per path, hides the path picker, and hides the board from Paths", async () => {
    const name = `Path board ${Date.now()}`;
    await page.goto(`${baseUrl}/paths`);
    await page.getByRole("button", { name: "Add path" }).first().click();
    await page.getByRole("textbox", { name: "New path name" }).fill(name);
    await page.locator(".path-create-form").getByRole("button", { name: "Add path" }).click();
    await page.getByRole("heading", { name }).waitFor();

    await page.goto(`${baseUrl}/board`);
    await page.getByRole("heading", { name: "Boards" }).waitFor();
    // /board reopens the remembered board (BS-04), so the new tab may sit under More.
    await page.locator(".board-tab").first().waitFor();
    await selectBoard(name);
    assert.equal(await page.locator(".kanban-column h2").allInnerTexts().then((names) => names.join("|")), "Backlog|Pending|In Progress|Done");
    await clickAddCard();
    await page.locator(".card-editor").waitFor();
    assert.equal(await page.locator(".card-editor .card-path-picker").count(), 0, "Path boards own their path");
    await closeCard();

    await page.goto(`${baseUrl}/paths`);
    const row = page.locator("li, article").filter({ has: page.getByRole("heading", { name }) }).last();
    await row.getByRole("button", { name: "Edit" }).click();
    const toggle = page.getByRole("switch", { name: "Show on board" });
    assert.equal(await toggle.isChecked(), true);
    await toggle.click();
    await page.locator(".prompt-dialog").getByRole("button", { name: "Hide board" }).click();
    await page.getByText(`${name} board is hidden`).waitFor();

    await page.goto(`${baseUrl}/board`);
    await page.getByRole("heading", { name: "Boards" }).waitFor();
    await boardSettled();
    assert.equal(await boardTab(name).count(), 0);
  });

  // AB-11, AB-12, AB-14, AB-17, AB-19
  it("shows every board in the All boards view, creates missing columns, and moves cards across boards", async () => {
    const stamp = Date.now();
    const alpha = `AB Alpha ${stamp}`, beta = `AB Beta ${stamp}`, review = `Review ${stamp}`;
    const ids = await page.evaluate(async ({ alpha, beta, review }) => {
      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("know_token")}` };
      const post = async (path, body) => (await fetch(`/api/v1${path}`, { method: "POST", headers, body: JSON.stringify(body) })).json();
      const a = await post("/boards", { name: alpha });
      const b = await post("/boards", { name: beta });
      await post(`/boards/${a.id}/statuses`, { name: review });
      await post(`/boards/${a.id}/cards`, { title: "AB alpha card" });
      await post(`/boards/${b.id}/cards`, { title: "AB beta card" });
      return { alpha: a.id, beta: b.id };
    }, { alpha, beta, review });
    const api = (path) => page.evaluate(async (target) => (await fetch(`/api/v1${target}`, { headers: { Authorization: `Bearer ${localStorage.getItem("know_token")}` } })).json(), path);

    await page.goto(`${baseUrl}/board`);
    await page.getByRole("heading", { name: "Boards" }).waitFor();
    await boardSettled();
    await clickCentered(page.getByRole("button", { name: "All boards" }));
    await page.waitForURL(/board=all/);
    const backlog = page.locator(".kanban-column").filter({ has: page.getByRole("heading", { name: "Backlog", exact: true }) });
    await backlog.locator(".board-card", { hasText: "AB alpha card" }).waitFor();
    assert.equal((await backlog.locator(".board-card", { hasText: "AB beta card" }).locator(".board-card-board").innerText()).trim(), beta);
    await page.getByRole("heading", { name: review, exact: true }).waitFor();
    const results = await new AxeBuilder({ page }).include(".kanban").analyze();
    assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));

    await page.evaluate(({ review }) => {
      const source = [...document.querySelectorAll(".board-card")].find((item) => item.textContent.includes("AB beta card"));
      const target = [...document.querySelectorAll(".kanban-column")].find((column) => column.querySelector("h2")?.textContent === review);
      const dataTransfer = new DataTransfer();
      source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }));
    }, { review });
    await page.getByText(`Added “${review}” to “${beta}”.`).waitFor();
    const betaStatuses = await api(`/boards/${ids.beta}/statuses`);
    const betaReview = betaStatuses.find((item) => item.name === review);
    assert.ok(betaReview, "Beta gained the column");
    assert.equal((await api(`/boards/${ids.beta}/cards`)).find((item) => item.title === "AB beta card").statusId, betaReview.id);

    await clickCentered(backlog.locator(".board-card", { hasText: "AB alpha card" }));
    await page.locator(".card-editor select[name='board']").selectOption(ids.beta);
    await closeCard();
    await backlog.locator(".board-card", { hasText: "AB alpha card" }).locator(".board-card-board", { hasText: beta }).waitFor();
    assert.equal((await api(`/boards/${ids.beta}/cards`)).some((item) => item.title === "AB alpha card"), true, "The card moved to Beta on the server");
    // The preference is saved in the background once the move lands.
    let remembered = null;
    for (let attempt = 0; attempt < 20 && remembered !== ids.beta; attempt += 1) { remembered = (await api("/preferences")).lastCardBoardId; if (remembered !== ids.beta) await page.waitForTimeout(100); }
    assert.equal(remembered, ids.beta, "The chosen board is remembered");

    const boardRequests = [];
    const track = (request) => { if (/\/api\/v1\/boards/.test(request.url())) boardRequests.push(request.url()); };
    page.on("request", track);
    await clickCentered(page.getByRole("link", { name: "Paths" }));
    await page.waitForURL(/\/paths/);
    await page.goBack();
    await backlog.locator(".board-card", { hasText: "AB alpha card" }).waitFor();
    page.off("request", track);
    assert.deepEqual(boardRequests, [], "Coming back to the All boards view fetches nothing");
  });

  // BS-05
  it("restores the board state in a new session", async () => {
    const token = await page.evaluate(() => localStorage.getItem("know_token"));
    const signedIn = async () => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        ...(iphoneProfile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      context.setDefaultTimeout(10000);
      await context.addInitScript((value) => localStorage.setItem("know_token", value), token);
      return context;
    };
    const api = (target, path, init = {}) => target.evaluate(async ({ path, init }) => (await fetch(`/api/v1${path}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("know_token")}` } })).json(), { path, init });
    const first = await signedIn();
    try {
      const tab = await first.newPage();
      await tab.goto(`${baseUrl}/board?board=all&view=kanban`);
      await tab.getByRole("heading", { name: "Boards" }).waitFor();
      const [board] = await api(tab, "/boards");
      await tab.goto(`${baseUrl}/board?board=${board.id}`);
      await tab.getByRole("button", { name: "Gantt" }).click();
      await tab.getByRole("button", { name: "Search cards" }).click();
      await tab.locator("#board-search-input").fill("needle");
      let stored = null;
      for (let attempt = 0; attempt < 30 && stored?.search !== "needle"; attempt += 1) { stored = (await api(tab, "/preferences")).board; if (stored?.search !== "needle") await tab.waitForTimeout(100); }
      assert.equal(stored.boardId, board.id);
      assert.equal(stored.view, "gantt");

      const second = await signedIn();
      try {
        const fresh = await second.newPage();
        await fresh.goto(`${baseUrl}/board`);
        await fresh.waitForURL((url) => url.searchParams.get("q") === "needle");
        const query = Object.fromEntries(new URL(fresh.url()).searchParams);
        assert.deepEqual(query, { board: board.id, view: "gantt", from: stored.ganttFrom, to: stored.ganttTo, q: "needle" });
        assert.equal(await fresh.locator("#board-search-input").inputValue(), "needle");
        await fresh.waitForFunction((id) => new URL(location.href).searchParams.get("board") === id, board.id);
      } finally {
        await second.close();
      }
    } finally {
      await api(page, "/preferences", { method: "PUT", body: JSON.stringify({ board: { boardId: null, view: "kanban", search: "" } }) });
      await first.close();
    }
  });
});
