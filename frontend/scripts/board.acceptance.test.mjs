import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "vite";
import { chromium, devices, webkit } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { activate, auditCloseAction, auditContainment, auditFocusCycle, chooseNativeOption, requireTouchInput } from "./overlay-audit.mjs";

let server, browser, viteCacheDir;
const browserEngine = process.env.BOARD_BROWSER === "webkit" ? webkit : chromium;
const screenshotDir = mkdtempSync(join(tmpdir(), "knowledge-base-board-screenshots-"));
const boardTemplate = { id: "board-1", name: "Product", archived: false };
const statuses = ["Backlog", "Pending", "In Progress", "Done"].map((name, index) => ({ id: `status-${index}`, name, position: index, archived: false, cardSort: "MANUAL" }));
const dateOnly = (offset = 0) => { const date = new Date(); date.setUTCDate(date.getUTCDate() + offset); return date.toISOString().slice(0, 10); };
const monthsFrom = (amount) => { const [year, month, day] = dateOnly().split("-").map(Number); const last = new Date(Date.UTC(year, month - 1 + amount + 1, 0)).getUTCDate(); return new Date(Date.UTC(year, month - 1 + amount, Math.min(day, last))).toISOString().slice(0, 10); };
const inclusiveDays = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
const cards = [{ id: "card-1", statusId: "status-0", title: "Ship timeline", body: "{}", priority: "HIGH", startDate: dateOnly(), dueDate: dateOnly(2), position: 0, archived: false, pathIds: ["path-1"], labelIds: ["label-design", "label-docs", "label-research", "label-backend", "label-frontend", "label-ops"] }];
const boardLabels = [["label-design", "Design"], ["label-docs", "Docs"], ["label-research", "Research"], ["label-backend", "Backend"], ["label-frontend", "Frontend"], ["label-ops", "Operations"], ["label-bug", "Bug"]].map(([id, name]) => ({ id, name, color: null, scopes: ["BOARD"] }));

for (const width of [390, 1440]) it(`scrolls time continuously with desktop wheel input at ${width}px`, async (t) => {
  const { page } = await fixture(t, width);
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: Array.from({ length: 40 }, (_, i) => ({ ...cards[0], id: `wheel-${i}`, title: `Wheel card ${i}`, position: i })) }));
  await boardAction(page, "Gantt");
  await page.locator(".timeline-row").nth(39).waitFor();
  const scroller = page.locator(".timeline-scroll");
  const markerText = `${dateOnly().slice(8, 10)}-${dateOnly().slice(5, 7)}`;
  const marker = page.locator(".timeline-days span").filter({ hasText: markerText }).first();
  const start = (await marker.boundingBox()).x;
  const box = await scroller.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 100);
  await page.mouse.wheel(-37, 0);
  await page.waitForTimeout(150);
  assert.ok(Math.abs((await marker.boundingBox()).x - start - 37) < 1, "Scrolling left must move time by exactly 37 pixels, including before the initial date");
  await page.mouse.wheel(83, 0);
  await page.waitForTimeout(150);
  assert.ok(Math.abs((await marker.boundingBox()).x - start + 46) < 1, "Small wheel movements must not snap to a day or window");
  const dayWidth = width <= 700 ? 132 : 80;
  const extent = () => scroller.evaluate((el) => ({ width: el.scrollWidth, left: el.scrollLeft, viewport: el.clientWidth }));
  const initial = await extent();
  const twoMonthsBefore = inclusiveDays(monthsFrom(-2), dateOnly()) - 1, twoMonthsAfter = inclusiveDays(dateOnly(), monthsFrom(2)) - 1;
  assert.ok(Math.abs((initial.left - 46) / dayWidth - twoMonthsBefore) < 1, "The timeline must start two months before the initial date");
  assert.ok(initial.width <= (twoMonthsBefore + twoMonthsAfter + 1) * dayWidth + initial.viewport + dayWidth * 2, `The initial window must cover about two months on each side (${initial.width / dayWidth} days)`);
  assert.ok(initial.width >= (twoMonthsBefore + twoMonthsAfter) * dayWidth, "The initial window must still reach two months ahead");
  // Travel well past both initial edges in ordinary steps; the window grows as it is reached.
  for (let step = 0; step < 24; step++) { await page.mouse.wheel(dayWidth * 25, 0); await page.waitForTimeout(60); }
  await page.mouse.wheel(13, 0);
  await page.waitForTimeout(150);
  const distantDay = page.locator(`.timeline-days span[data-date="${dateOnly(600)}"]`);
  assert.ok(Math.abs((await distantDay.boundingBox()).x - start + 59) < 1, "Travelling forward past the loaded window must keep the exact date position");
  assert.ok((await extent()).width > initial.width, "Reaching the end must load more dates");
  assert.ok(await page.locator(".timeline-days span").count() < 100, "Only nearby dates should be rendered after travelling years");
  for (let step = 0; step < 30; step++) { await page.mouse.wheel(-dayWidth * 25, 0); await page.waitForTimeout(60); }
  await page.mouse.wheel(-13, 0);
  await page.waitForTimeout(150);
  const earlyDay = page.locator(`.timeline-days span[data-date="${dateOnly(-150)}"]`);
  assert.ok(Math.abs((await earlyDay.boundingBox()).x - start + 46) < 1, "Scrolling before the loaded window must prepend dates without moving the view");
  for (let step = 0; step < 6; step++) { await page.mouse.wheel(dayWidth * 25, 0); await page.waitForTimeout(60); }
  await page.waitForTimeout(150);
  assert.ok(Math.abs((await marker.boundingBox()).x - start + 46) < 1, "Returning must restore the same date position without drift");
  await page.mouse.wheel(46, 0);
  await page.waitForTimeout(150);
  await page.mouse.wheel(-46, 0);
  await page.waitForTimeout(150);
  await page.mouse.wheel(0, 83);
  await page.waitForTimeout(150);
  assert.ok(Math.abs((await marker.boundingBox()).x - start + 46) < 1, "Vertical wheel input must keep time stationary");
  assert.equal(await scroller.evaluate((el) => el.scrollTop), 83);
  assert.equal(await page.locator(".timeline-label-pane").evaluate((el) => el.scrollTop), 83);
  await page.mouse.wheel(-46, 0);
  await page.waitForTimeout(150);
  assert.ok(Math.abs((await marker.boundingBox()).x - start) < 1);
  await page.keyboard.down("Shift");
  await page.mouse.wheel(0, 37);
  await page.keyboard.up("Shift");
  await page.waitForTimeout(150);
  assert.ok(Math.abs((await marker.boundingBox()).x - start + 37) < 1, "Shift-wheel must support ordinary mice");
  const labels = await page.locator(".timeline-label-pane").boundingBox();
  await page.mouse.move(labels.x + labels.width / 2, labels.y + 100);
  await page.mouse.wheel(-37, 0);
  await page.waitForTimeout(150);
  assert.ok(Math.abs((await marker.boundingBox()).x - start) < 1, "Horizontal input over the labels must also scroll time");
  await page.screenshot({ path: join(screenshotDir, `gantt-native-wheel-${width}.png`) });
});

it("keeps the full-width Gantt card list inside the visible shell", async (t) => {
  const { page } = await fixture(t, 1600);
  await boardAction(page, "Gantt");
  await activate(page.getByRole("button", { name: "Expand timeline to full width", exact: true }));
  const heading = page.locator(".timeline-label-heading");
  await heading.waitFor();
  const visible = await heading.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return document.elementFromPoint(rect.left + 10, rect.top + 10) === element;
  });
  assert.equal(visible, true, "Card heading must not be clipped by the page container in wide mode");
});

it("opens a Kanban card from its semantic title action with the keyboard", async (t) => {
  const { page } = await fixture(t, 1440);

  const openCard = page.getByRole("button", { name: "Ship timeline", exact: true });
  await openCard.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Edit card" }).waitFor();
});

// The width toggle sits on the timeline's top-right corner; the Gantt clips
// overflow, so the whole button must stay inside it in both widths, and the
// wide timeline must keep its vertical scrollbar inside the viewport.
for (const width of [1440, 1600]) it(`keeps the Gantt width toggle and vertical scrollbar visible in both widths at ${width}px`, async (t) => {
  // Headless Chromium hides scrollbars by default; this check needs real ones.
  const shared = browser, scrollbarBrowser = await chromium.launch({ headless: !process.env.BOARD_HEADED, ignoreDefaultArgs: ["--hide-scrollbars"] });
  t.after(() => scrollbarBrowser.close());
  browser = scrollbarBrowser;
  const { page } = await fixture(t, width).finally(() => { browser = shared; });
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: Array.from({ length: 40 }, (_, i) => ({ ...cards[0], id: `tall-${i}`, title: `Tall card ${i}`, position: i })) }));
  await boardAction(page, "Gantt");
  await page.locator(".timeline-row").nth(39).waitFor();
  const check = () => page.evaluate(() => {
    const gantt = document.querySelector(".gantt").getBoundingClientRect();
    const toggleEl = document.querySelector(".gantt-width-toggle"), toggle = toggleEl.getBoundingClientRect();
    const scroller = document.querySelector(".timeline-scroll"), box = scroller.getBoundingClientRect();
    const midX = toggle.left + toggle.width / 2, midY = toggle.top + toggle.height / 2;
    // The toggle is round, so probe just inside its top, right, bottom and left edges.
    const corners = [[midX, toggle.top + 2], [toggle.right - 2, midY], [midX, toggle.bottom - 2], [toggle.left + 2, midY]];
    const scrollbarX = box.right - (scroller.offsetWidth - scroller.clientWidth) / 2, scrollbarY = box.top + box.height / 2;
    return {
      toggleInside: toggle.top >= gantt.top && toggle.right <= gantt.right && toggle.left >= gantt.left && toggle.bottom <= gantt.bottom,
      toggleHit: corners.every(([x, y]) => toggleEl.contains(document.elementFromPoint(x, y))),
      toggleClearsScrollbar: toggle.right <= box.right - (scroller.offsetWidth - scroller.clientWidth),
      scrollbarWidth: scroller.offsetWidth - scroller.clientWidth,
      scrollerRight: box.right, viewport: document.documentElement.clientWidth,
      scrollbarHit: document.elementFromPoint(scrollbarX, scrollbarY) === scroller,
    };
  });
  for (const [mode, name] of [["page width", "Expand timeline to full width"], ["full width", "Collapse timeline to page width"]]) {
    if (mode === "full width") { await activate(page.getByRole("button", { name: "Expand timeline to full width", exact: true })); await page.getByRole("button", { name, exact: true }).waitFor(); await page.waitForTimeout(100); }
    const state = await check();
    assert.equal(state.toggleInside, true, `The width toggle must sit inside the Gantt's clipping box at ${mode}`);
    assert.equal(state.toggleHit, true, `The whole width toggle must be visible and clickable at ${mode}`);
    assert.equal(state.toggleClearsScrollbar, true, `The width toggle must not cover the vertical scrollbar at ${mode}`);
    assert.ok(state.scrollbarWidth > 0, `The timeline must show a vertical scrollbar at ${mode}`);
    assert.ok(state.scrollerRight <= state.viewport, `The timeline's right edge (${state.scrollerRight}) must stay inside the viewport (${state.viewport}) at ${mode}`);
    assert.equal(state.scrollbarHit, true, `The vertical scrollbar must not be covered or clipped at ${mode}`);
    await page.screenshot({ path: join(screenshotDir, `gantt-width-toggle-${mode.replace(" ", "-")}-${width}.png`) });
  }
});

// The card list toggle sits on the timeline's top-left edge, just right of the
// card list; hiding the list gives the timeline the whole Gantt width.
for (const width of [390, 1440]) it(`hides the Gantt card list from the timeline's top-left edge at ${width}px`, async (t) => {
  const { page } = await fixture(t, width);
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: Array.from({ length: 40 }, (_, i) => ({ ...cards[0], id: `list-${i}`, title: `List card ${i}`, position: i })) }));
  await boardAction(page, "Gantt");
  await page.locator(".timeline-row").nth(39).waitFor();
  const url = page.url();
  const measure = () => page.evaluate(() => {
    const gantt = document.querySelector(".gantt").getBoundingClientRect(), layout = document.querySelector(".timeline-layout").getBoundingClientRect();
    const scroller = document.querySelector(".timeline-scroll"), box = scroller.getBoundingClientRect();
    const header = scroller.querySelector(".timeline-header").getBoundingClientRect();
    const toggleEl = document.querySelector(".gantt-labels-toggle"), toggle = toggleEl.getBoundingClientRect();
    const hit = [toggleEl, ...toggleEl.querySelectorAll("*")];
    const midX = toggle.left + toggle.width / 2, midY = toggle.top + toggle.height / 2;
    const corners = [[midX, toggle.top + 2], [toggle.right - 2, midY], [midX, toggle.bottom - 2], [toggle.left + 2, midY]];
    const pane = document.querySelector(".timeline-label-pane");
    const target = getComputedStyle(toggleEl, "::after");
    return {
      label: toggleEl.getAttribute("aria-label"), expanded: toggleEl.getAttribute("aria-expanded"),
      paneVisible: pane.getBoundingClientRect().width > 0, paneTop: pane.scrollTop, timelineTop: scroller.scrollTop,
      offsetLeft: toggle.left - box.left, insideHeader: toggle.top >= header.top && toggle.bottom <= header.bottom,
      insideGantt: toggle.left >= gantt.left && toggle.right <= gantt.right && toggle.top >= gantt.top && toggle.bottom <= gantt.bottom,
      hit: corners.every(([x, y]) => hit.includes(document.elementFromPoint(x, y))),
      timelineLeft: box.left - layout.left, timelineWidth: box.width, layoutWidth: layout.width,
      touchTarget: Math.max(toggle.width, toggle.height, Math.abs(parseFloat(target.top) || 0) * 2 + toggle.height),
    };
  });
  const shown = await measure();
  assert.equal(shown.label, "Hide card list");
  assert.equal(shown.expanded, "true");
  assert.equal(shown.paneVisible, true);
  assert.ok(shown.offsetLeft >= 0 && shown.offsetLeft <= 12, `The toggle must sit on the timeline's left edge (offset ${shown.offsetLeft})`);
  assert.equal(shown.insideHeader, true, "The toggle must sit in the timeline's header row");
  assert.equal(shown.insideGantt, true);
  assert.equal(shown.hit, true, "The whole toggle must be visible and clickable");
  if (width <= 700) assert.ok(shown.touchTarget >= 44, `The phone touch target must be at least 44px (${shown.touchTarget})`);
  await page.screenshot({ path: join(screenshotDir, `gantt-card-list-shown-${width}.png`) });

  await activate(page.getByRole("button", { name: "Hide card list", exact: true }));
  await page.getByRole("button", { name: "Show card list", exact: true }).waitFor();
  await page.waitForTimeout(100);
  const hidden = await measure();
  assert.equal(hidden.expanded, "false");
  assert.equal(hidden.paneVisible, false, "The card list must be hidden");
  assert.ok(hidden.timelineLeft <= 2, `The timeline must start at the Gantt's left edge (${hidden.timelineLeft})`);
  assert.ok(hidden.timelineWidth >= hidden.layoutWidth - 2, "The timeline must fill the whole Gantt width");
  assert.ok(hidden.offsetLeft >= 0 && hidden.offsetLeft <= 12, `The toggle must stay on the timeline's left edge (offset ${hidden.offsetLeft})`);
  assert.equal(hidden.insideHeader, true);
  assert.equal(hidden.hit, true);
  assert.equal(page.url(), url, "Toggling the card list must not change the URL");
  assert.equal(await page.locator(".timeline-row").count(), 40);
  const results = await new AxeBuilder({ page }).analyze();
  assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));
  await page.screenshot({ path: join(screenshotDir, `gantt-card-list-hidden-${width}.png`) });

  await page.locator(".timeline-scroll").evaluate((element) => { element.scrollTop = 300; element.dispatchEvent(new Event("scroll")); });
  await activate(page.getByRole("button", { name: "Show card list", exact: true }));
  await page.getByRole("button", { name: "Hide card list", exact: true }).waitFor();
  await page.waitForTimeout(100);
  const again = await measure();
  assert.equal(again.paneVisible, true);
  assert.ok(again.timelineTop > 0 && Math.abs(again.paneTop - again.timelineTop) <= 1, `The card list must scroll with the timeline (${again.paneTop} vs ${again.timelineTop})`);
  assert.equal(page.url(), url);
  if (width > 700) {
    await activate(page.getByRole("button", { name: "Expand timeline to full width", exact: true }));
    await page.getByRole("button", { name: "Collapse timeline to page width", exact: true }).waitFor();
    await page.waitForTimeout(100);
    const wide = await measure();
    assert.equal(wide.hit, true, "The whole toggle must be visible and clickable at full width");
    assert.ok(wide.offsetLeft >= 0 && wide.offsetLeft <= 12 && wide.insideHeader && wide.insideGantt, "The toggle must stay on the timeline's top-left edge at full width");
    assert.equal(wide.expanded, "true", "The width toggle must not change the card list");
  }
});

it("spaces card dates tightly: the title's gap above, the card's top padding below", async (t) => {
  const { page } = await fixture(t, 1440);
  const dates = page.locator(".board-card .card-dates").first();
  await dates.waitFor();
  const spacing = await dates.evaluate((line) => {
    const card = line.closest(".board-card");
    const title = card.querySelector("h3");
    const style = getComputedStyle(card);
    const cardBox = card.getBoundingClientRect(), lineBox = line.getBoundingClientRect();
    return {
      above: lineBox.top - title.getBoundingClientRect().bottom,
      titleMargin: parseFloat(getComputedStyle(title).marginBottom),
      below: cardBox.bottom - parseFloat(style.borderBottomWidth) - lineBox.bottom,
      top: parseFloat(style.paddingTop),
    };
  });
  assert.ok(Math.abs(spacing.above - spacing.titleMargin) < 0.5, `The dates must sit ${spacing.titleMargin}px under the title, not ${spacing.above}px`);
  assert.ok(Math.abs(spacing.below - spacing.top) < 0.5, `The card must end ${spacing.top}px after the dates, like its top padding, not ${spacing.below}px`);
});

it("ends an undated card with its top padding below the title", async (t) => {
  const { page } = await fixture(t, 1440, true);
  const card = page.locator(".board-card").first();
  await card.locator("h3").waitFor();
  const spacing = await card.evaluate((element) => {
    const style = getComputedStyle(element);
    return { below: element.getBoundingClientRect().bottom - parseFloat(style.borderBottomWidth) - element.querySelector("h3").getBoundingClientRect().bottom, top: parseFloat(style.paddingTop) };
  });
  assert.ok(Math.abs(spacing.below - spacing.top) < 0.5, `The card must end ${spacing.top}px after the title, not ${spacing.below}px`);
});

it("uses the standard 10px nav bar bottom margin in Kanban and Gantt", async (t) => {
  const { page } = await fixture(t, 1440);
  const headerMargin = () => page.locator(".dashboard-shell > header").evaluate((element) => getComputedStyle(element).marginBottom);
  assert.equal(await headerMargin(), "10px", "Kanban uses the shared shell spacing");
  await boardAction(page, "Gantt");
  await page.locator(".board-page-gantt").waitFor();
  assert.equal(await headerMargin(), "10px", "Gantt uses the shared shell spacing");
});

for (const width of [390, 1440]) it(`pins Gantt card titles to the visible left edge until the bar ends at ${width}px`, async (t) => {
  const { page } = await fixture(t, width);
  await boardAction(page, "Gantt");
  await page.locator(".timeline-bar-title").waitFor();
  const initial = await page.evaluate(() => {
    const scroller = document.querySelector(".timeline-scroll");
    const bar = document.querySelector(".timeline-bar");
    if (!scroller || !bar) throw new Error("Expected a Gantt bar and timeline scroller");
    return { scrollLeft: scroller.scrollLeft, scrollerLeft: scroller.getBoundingClientRect().left, barLeft: bar.getBoundingClientRect().left };
  });
  await page.locator(".timeline-scroll").evaluate((scroller, initial) => {
    scroller.scrollLeft = initial.scrollLeft + initial.barLeft - initial.scrollerLeft + 20;
  }, initial);
  const pinned = await page.evaluate(() => {
    const scroller = document.querySelector(".timeline-scroll");
    const title = document.querySelector(".timeline-bar-title");
    const barButton = title?.closest(".timeline-bar");
    if (!scroller || !title || !barButton) throw new Error("Expected a Gantt title inside its card bar");
    return { scrollerLeft: scroller.getBoundingClientRect().left, titleLeft: title.getBoundingClientRect().left, titleRight: title.getBoundingClientRect().right, barButtonRight: barButton.getBoundingClientRect().right };
  });
  assert.ok(Math.abs(pinned.titleLeft - pinned.scrollerLeft) < 1, "The title must stick to the visible left edge when its bar starts offscreen");
  assert.ok(pinned.titleRight <= pinned.barButtonRight + 1, "The title must stay within the bar's available space");

  await page.locator(".timeline-scroll").evaluate((scroller, pinned) => {
    scroller.scrollLeft += pinned.barButtonRight - pinned.scrollerLeft + 10;
  }, pinned);
  const pastBar = await page.evaluate(() => {
    const scroller = document.querySelector(".timeline-scroll");
    const title = document.querySelector(".timeline-bar-title");
    if (!scroller || !title) throw new Error("Expected the Gantt title to remain mounted");
    return { scrollerLeft: scroller.getBoundingClientRect().left, titleLeft: title.getBoundingClientRect().left };
  });
  assert.ok(pastBar.titleLeft < pastBar.scrollerLeft, "The title must move out with the bar once its available space ends");
});

it("uses a path's custom text color on its Gantt bar", async (t) => {
  const { page } = await fixture(t, 1440, false, false, false, false, false, 409, false, 0, "status-0", "#102030");
  await boardAction(page, "Gantt");
  await page.locator(".timeline-bar-title").waitFor();
  const colors = await page.locator(".timeline-bar").evaluate((bar) => ({
    background: getComputedStyle(bar).backgroundColor,
    text: getComputedStyle(bar).color,
  }));
  assert.deepEqual(colors, { background: "rgb(18, 171, 120)", text: "rgb(16, 32, 48)" });
});

for (const width of [390, 1440]) it(`previews automatic and custom path text colors at ${width}px`, async (t) => {
  const { page } = await fixture(t, width);
  await page.goto(new URL("/paths", page.url()).toString());
  await page.getByRole("heading", { name: "Paths" }).waitFor();
  await activate(page.getByRole("button", { name: "Add path", exact: true }));
  await page.locator(".path-create-dialog").waitFor();
  await activate(page.getByRole("button", { name: "Choose path color: Blue (#3B82F6)" }));
  const preview = page.locator(".path-create-dialog .path-text-color-preview");
  assert.equal(await preview.evaluate((element) => getComputedStyle(element).color), "rgb(0, 0, 0)");
  await activate(page.locator("#new-path-text-color-custom"));
  await page.locator('.path-create-dialog input[aria-label="Custom path text color"]').fill("#102030");
  assert.equal(await preview.evaluate((element) => getComputedStyle(element).color), "rgb(16, 32, 48)");
  await page.screenshot({ path: join(screenshotDir, `path-text-color-${width}.png`) });
});

for (const width of [390, 1440]) it(`keeps Gantt rows aligned while scrolling at ${width}px`, async (t) => {
  const { page } = await fixture(t, width);
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: Array.from({ length: 40 }, (_, i) => ({ ...cards[0], id: `scroll-${i}`, title: `Scroll card ${i}`, position: i })) }));
  await boardAction(page, "Gantt");
  await page.locator(".timeline-row").nth(39).waitFor();
  for (const top of [0, 200, 100000]) {
    await page.locator(".timeline-scroll").evaluate((el, top) => { el.scrollTop = top; el.dispatchEvent(new Event("scroll")); }, top);
    const drift = await page.evaluate(() => {
      const labels = [...document.querySelectorAll(".timeline-label-row")];
      return [...document.querySelectorAll(".timeline-row")].map((row, i) => Math.abs(row.getBoundingClientRect().top - labels[i].getBoundingClientRect().top));
    });
    assert.ok(drift.every((delta) => delta < 1), `Rows drift at scroll ${top}: ${drift.slice(0, 3)}`);
  }
  await page.screenshot({ path: join(screenshotDir, `gantt-scroll-${width}.png`) });
});

// GH-05, GH-07
it("highlights a Gantt card after its dates change on the timeline", async (t) => {
  const { page } = await fixture(t, 1440);
  await boardAction(page, "Gantt");
  await page.locator(".timeline-card").waitFor();
  const row = page.locator('.timeline-row[data-card-id="card-1"]'), label = page.locator(".timeline-label").first();
  const highlighted = async () => ({ row: await row.evaluate((element) => element.classList.contains("last-changed")), label: await label.evaluate((element) => element.classList.contains("last-changed")) });
  const plainLabel = await label.evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.deepEqual(await highlighted(), { row: false, label: false });
  const drag = async (selector, days) => {
    const box = await page.locator(selector).boundingBox();
    const day = await page.locator(".timeline-days span").first().boundingBox();
    const saved = cardSaved(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + days * day.width, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await saved;
    await page.waitForFunction(() => document.querySelector(".timeline-row")?.classList.contains("last-changed"));
  };

  await drag(".timeline-bar", 2);
  const savedAt = Date.now();
  assert.deepEqual(await highlighted(), { row: true, label: true });
  const look = await page.evaluate(() => {
    const label = document.querySelector(".timeline-label"), row = document.querySelector(".timeline-row"), card = document.querySelector(".timeline-card");
    return { label: getComputedStyle(label).backgroundColor, labelTransition: getComputedStyle(label).transitionDuration, row: getComputedStyle(row).backgroundColor, ring: getComputedStyle(card).boxShadow };
  });
  assert.notEqual(look.label, plainLabel, "The changed card's label must be tinted");
  assert.notEqual(look.row, "rgba(0, 0, 0, 0)", "The changed card's timeline row must be tinted");
  assert.notEqual(look.ring, "none", "The changed card's bar must carry a ring that shows on any card color");
  assert.ok(parseFloat(look.labelTransition) <= 0.01, `The highlight must not animate under reduced motion, got ${look.labelTransition}`);
  await page.screenshot({ path: join(screenshotDir, "gantt-change-highlight-1440.png") });
  await page.waitForFunction(() => !document.querySelector(".timeline-row")?.classList.contains("last-changed"), null, { timeout: 6000 });
  const elapsed = Date.now() - savedAt;
  assert.ok(elapsed >= 3500 && elapsed <= 5000, `The highlight must last about four seconds, lasted ${elapsed}ms`);
  assert.deepEqual(await highlighted(), { row: false, label: false });

  await drag(".timeline-resize:last-child", 1);
  assert.deepEqual(await highlighted(), { row: true, label: true });
  await page.waitForFunction(() => !document.querySelector(".timeline-row")?.classList.contains("last-changed"), null, { timeout: 6000 });
  await drag(".timeline-resize:first-child", -1);
  assert.deepEqual(await highlighted(), { row: true, label: true });
});

// GH-05
it("highlights an unscheduled Gantt card after it gets a date", async (t) => {
  const { page } = await fixture(t, 1440);
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: [{ ...cards[0], startDate: undefined, dueDate: undefined }] }));
  await boardAction(page, "Gantt");
  const track = page.getByRole("button", { name: "Choose a date for Ship timeline" });
  await track.waitFor();
  const saved = cardSaved(page);
  await activate(track);
  await saved;
  await page.waitForFunction(() => document.querySelector(".timeline-row")?.classList.contains("last-changed") && document.querySelector(".timeline-label")?.classList.contains("last-changed"));
});

it("sets an inclusive date range on an unscheduled Gantt card with keyboard input", async (t) => {
  const { page, getCardUpdateRequests } = await fixture(t, 1440);
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: [{ ...cards[0], startDate: undefined, dueDate: undefined }] }));
  await boardAction(page, "Gantt");
  const control = page.getByRole("button", { name: "Choose a date for Ship timeline" });
  await control.waitFor();
  const dates = await page.locator(".timeline-days span[data-date]").evaluateAll((els) => els.map((el) => el.getAttribute("data-date")));
  assert.ok(dates.length >= 3);
  const saved = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().includes("/cards/card-1"));
  await control.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Enter");
  const request = await saved;
  const input = request.request().postDataJSON();
  assert.equal(input.startDate, dates[1]);
  assert.equal(input.dueDate, dates[2]);
  assert.equal(getCardUpdateRequests(), 1);
  await page.waitForFunction(() => document.querySelector('.timeline-card')?.getAttribute('aria-busy') === 'false');
  assert.equal(await page.locator(".timeline-bar").getAttribute("aria-label"), "Ship timeline");
});

it("sets one date on an unscheduled Gantt card with a phone-width touch tap", async (t) => {
  const { page, getCardUpdateRequests } = await fixture(t, 390);
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: [{ ...cards[0], startDate: undefined, dueDate: undefined }] }));
  await boardAction(page, "Gantt");
  const control = page.getByRole("button", { name: "Choose a date for Ship timeline" });
  await control.waitFor();
  const bounds = await control.boundingBox();
  assert.ok(bounds && bounds.height >= 44, `The unscheduled row touch target must be at least 44px high (${bounds?.height}px)`);
  const days = page.locator(".timeline-days span[data-date]");
  const visibleDay = await days.evaluateAll((elements) => elements.map((element) => {
    const rect = element.getBoundingClientRect();
    return { date: element.getAttribute("data-date"), x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }).find((day) => day.date && day.x >= 150 && day.x + day.width <= innerWidth));
  assert.ok(visibleDay, "At least one Gantt day must be visible for touch selection");
  const hitTarget = await page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return { tag: hit?.tagName, className: hit instanceof HTMLElement ? hit.className : "", label: hit?.getAttribute("aria-label") };
  }, { x: visibleDay.x + visibleDay.width / 2, y: bounds.y + bounds.height / 2 });
  assert.match(`${hitTarget.tag} ${hitTarget.className}`, /timeline-unscheduled/);
  const saved = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().includes("/cards/card-1"));
  await page.touchscreen.tap(visibleDay.x + visibleDay.width / 2, bounds.y + bounds.height / 2);
  const input = (await saved).request().postDataJSON();
  assert.equal(input.startDate, visibleDay.date);
  assert.equal(input.dueDate, undefined, "A touch tap sets one date without adding a range end");
  assert.equal(getCardUpdateRequests(), 1);
});

// GO-04, GO-05, GO-06
for (const width of [390, 1440]) it(`pins off-screen card arrows to the timeline edges and jumps to the card at ${width}px`, async (t) => {
  const { page } = await fixture(t, width);
  const offscreen = [["earlier", "Earlier card", dateOnly(-20), dateOnly(-18)], ["visible", "Visible card", dateOnly(), dateOnly(1)], ["later", "Later card", dateOnly(60), dateOnly(61)]];
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: offscreen.map(([id, title, startDate, dueDate], position) => ({ ...cards[0], id, title, startDate, dueDate, position })) }));
  await boardAction(page, "Gantt");
  await page.locator(".timeline-row").nth(2).waitFor();
  const earlierArrow = page.getByRole("button", { name: `Show Earlier card on the timeline, starting ${dateOnly(-20)}` });
  const laterArrow = page.getByRole("button", { name: `Show Later card on the timeline, starting ${dateOnly(60)}` });
  await earlierArrow.waitFor();
  await laterArrow.waitFor();
  assert.equal(await page.locator(".timeline-row").nth(1).locator(".timeline-offscreen-arrow").count(), 0);
  const geometry = () => page.evaluate(() => {
    const scroller = document.querySelector(".timeline-scroll");
    const rows = [...document.querySelectorAll(".timeline-row")];
    const box = (element) => element?.getBoundingClientRect();
    const view = box(scroller);
    return {
      left: view.left + scroller.clientLeft,
      right: view.left + scroller.clientLeft + scroller.clientWidth,
      rows: rows.map((row) => { const arrow = row.querySelector(".timeline-offscreen-arrow"); const r = box(row), a = box(arrow); return a ? { rowHeight: r.height, rowMiddle: r.top + r.height / 2, arrowMiddle: a.top + a.height / 2, left: a.left, right: a.right, width: a.width, height: a.height } : null; }),
    };
  });
  const minimum = width <= 390 ? 44 : 24;
  const check = (g) => {
    const [earlier, , later] = g.rows;
    assert.ok(Math.abs(earlier.left - g.left) < 2, `Left arrow must sit at the visible left edge: ${earlier.left} vs ${g.left}`);
    assert.ok(Math.abs(later.right - g.right) < 2, `Right arrow must sit at the visible right edge: ${later.right} vs ${g.right}`);
    for (const arrow of [earlier, later]) {
      assert.ok(Math.abs(arrow.arrowMiddle - arrow.rowMiddle) < 1.5, "Arrows are centered on their card's row");
      assert.ok(arrow.width >= minimum && arrow.height >= minimum - 10, `Arrow hit target is too small: ${arrow.width}x${arrow.height}`);
      assert.ok(arrow.height <= arrow.rowHeight, `Arrow must fit inside its row: ${arrow.height} > ${arrow.rowHeight}`);
    }
  };
  check(await geometry());
  await page.screenshot({ path: join(screenshotDir, `gantt-offscreen-arrows-${width}.png`) });

  // Scrolling a little keeps both arrows pinned to the visible edges.
  await page.locator(".timeline-scroll").evaluate((scroller) => { scroller.scrollLeft += 150; });
  await page.waitForTimeout(100);
  check(await geometry());

  // Scrolling the earlier card into view removes its arrow.
  const dayWidth = width <= 390 ? 132 : 80;
  await page.locator(".timeline-scroll").evaluate((scroller, offset) => { scroller.scrollLeft -= offset; }, dayWidth * 19 + 150);
  await page.locator(".timeline-row").nth(0).locator(".timeline-card").waitFor();
  assert.equal(await earlierArrow.count(), 0);
  await page.locator(".timeline-scroll").evaluate((scroller, offset) => { scroller.scrollLeft += offset; }, dayWidth * 19);
  await earlierArrow.waitFor();

  await page.keyboard.press("Shift"); // Keyboard modality, so programmatic focus matches :focus-visible.
  await earlierArrow.focus();
  assert.notEqual(await earlierArrow.evaluate((element) => getComputedStyle(element).outlineStyle), "none", "Focused arrows show a focus ring");
  await activate(earlierArrow);
  await page.waitForFunction((from) => new URL(location.href).searchParams.get("from") === from, dateOnly(-20));
  assert.equal(await page.locator(".board-gantt-start-date").inputValue(), dateOnly(-20));
  await page.locator(".timeline-row").nth(0).locator(".timeline-card").waitFor();
  assert.equal(await earlierArrow.count(), 0);
  const cardLeft = await page.evaluate(() => document.querySelector(".timeline-row .timeline-card").getBoundingClientRect().left - document.querySelector(".timeline-scroll").getBoundingClientRect().left);
  assert.ok(Math.abs(cardLeft) < 2, `The card's start must be at the timeline start: ${cardLeft}`);
});

// GO-07
for (const width of [390, 1440]) it(`ends the timeline at a future card from its right edge arrow at ${width}px`, async (t) => {
  const { page } = await fixture(t, width);
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: [{ ...cards[0], id: "later", title: "Later card", startDate: dateOnly(60), dueDate: dateOnly(61), position: 0 }] }));
  await boardAction(page, "Gantt");
  const laterArrow = page.getByRole("button", { name: `Show Later card on the timeline, starting ${dateOnly(60)}` });
  await activate(laterArrow);
  await page.waitForFunction((to) => new URL(location.href).searchParams.get("to") === to, dateOnly(61));
  const url = new URL(page.url());
  assert.equal(inclusiveDays(url.searchParams.get("from"), url.searchParams.get("to")), 14, "The range keeps its length");
  assert.equal(await page.locator(".board-gantt-end-date").inputValue(), dateOnly(61));
  await page.locator(".timeline-row .timeline-card").waitFor();
  assert.equal(await laterArrow.count(), 0);
  const gap = await page.evaluate(() => {
    const scroller = document.querySelector(".timeline-scroll");
    const view = scroller.getBoundingClientRect();
    return view.left + scroller.clientLeft + scroller.clientWidth - document.querySelector(".timeline-row .timeline-card").getBoundingClientRect().right;
  });
  assert.ok(Math.abs(gap) < 2, `The card's end must be at the visible right edge: ${gap}`);
  await page.screenshot({ path: join(screenshotDir, `gantt-offscreen-right-jump-${width}.png`) });
});

before(async () => {
  // Start from a cold cache and finish optimization before concurrent browser
  // cases begin, so Vite cannot reload their pages during lazy Vuetify imports.
  viteCacheDir = await mkdtemp(join(tmpdir(), "knowledge-base-board-vite-"));
  server = await createServer({
    cacheDir: viteCacheDir,
    optimizeDeps: {
      include: [
        "vuetify/components/VBtn",
        "vuetify/components/VCard",
        "vuetify/components/VDialog",
        "vuetify/components/VIcon",
        "vuetify/components/VList",
        "vuetify/components/VSelect",
        "vuetify/components/VSnackbar",
        "vuetify/components/VMenu",
        "vuetify/components/VChip",
        "vuetify/components/VTable",
      ],
    },
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await server.listen();
  const optimizer = server.environments.client.depsOptimizer;
  await Promise.all(Object.values(optimizer.metadata.discovered).map(({ processing }) => processing));
  const optimized = optimizer.metadata.optimized;
  for (const dependency of [
    "vuetify/components/VBtn",
    "vuetify/components/VCard",
    "vuetify/components/VDialog",
    "vuetify/components/VIcon",
    "vuetify/components/VList",
    "vuetify/components/VSelect",
    "vuetify/components/VSnackbar",
    "vuetify/components/VMenu",
    "vuetify/components/VChip",
    "vuetify/components/VTable",
  ]) {
    assert.ok(optimized[dependency], `${dependency} must be ready before Chromium tests can trigger a dev-server reload`);
  }
  browser = await browserEngine.launch({ headless: !process.env.BOARD_HEADED });
});
after(async () => { await browser?.close(); await server?.close(); if (viteCacheDir) await rm(viteCacheDir, { recursive: true, force: true }); });

async function fixture(t, width = 390, dense = false, failBoard = false, archivedStatus = false, archivedBoard = false, failCardUpdateOnce = false, failCardUpdateStatus = 409, failPageOnce = false, delayCardUpdateMs = 0, firstCardStatus = "status-0", pathTextColor = null, failCardMoveOnce = false) {
  const iphoneWebKit = process.env.BOARD_BROWSER === "webkit" && width <= 390;
  const context = await browser.newContext({ ...(iphoneWebKit ? devices["iPhone 13"] : {}), viewport: { width, height: 900 }, ...(iphoneWebKit ? { screen: { width, height: 900 } } : {}), hasTouch: width <= 390, colorScheme: "light", reducedMotion: "reduce" });
  t.after(() => context.close());
  if (width <= 390) await requireTouchInput(t, context);
  // Each fixture owns its board so a rename cannot leak into another test.
  const board = { ...boardTemplate };
  const fixtureCards = dense ? Array.from({ length: 21 }, (_, index) => ({ id: `dense-${index}`, statusId: "status-0", title: `Dense card ${index + 1}`, body: "{}", priority: "MEDIUM", position: index, archived: false, pathIds: [], labelIds: [] })) : cards.map((card, index) => ({ ...card, ...(index === 0 ? { statusId: firstCardStatus } : {}) }));
  const fixtureStatuses = statuses.map((status) => ({ ...status }));
  if (archivedStatus) fixtureStatuses[3].archived = true;
  let boardArchiveRequests = 0;
  let boardIsArchived = archivedBoard;
  let cardUpdateRequests = 0;
  let cardMoveRequests = 0;
  let cardUpdateFailures = 0;
  let pageFailures = 0;
  let lazyPageRequests = 0;
  const sortRequests = [];
  const timerStarts = [];
  let runningTimer = null;
  const firstPageRequests = [];
  await context.addInitScript(() => localStorage.setItem("know_token", "board-test-token"));
  await context.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    let body = [];
    const request = route.request();
    const method = request.method();
    if (failBoard && path === "/boards/board-1/statuses") { await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "offline" }) }); return; }
    if (path === "/boards") {
      const wantsArchived = new URL(request.url()).searchParams.get("archived") === "true";
      body = wantsArchived ? (boardIsArchived ? [{ ...board, archived: true }] : []) : (boardIsArchived ? [] : [board]);
    }
    else if (path === "/boards/board-1/statuses") body = fixtureStatuses;
    else if (path === "/boards/board-1/cards") { const wantsArchived = new URL(request.url()).searchParams.get("archived") === "true"; body = fixtureCards.filter((card) => Boolean(card.archived) === wantsArchived); }
    else if (path === "/boards/board-1/cards/page") { const url = new URL(request.url()); const statusId = url.searchParams.get("statusId"); const cursor = Number(url.searchParams.get("cursor") || -1); const limit = Number(url.searchParams.get("limit") || 20); if (cursor >= 19) lazyPageRequests += 1; if (cursor === -1) firstPageRequests.push(statusId); if (failPageOnce && cursor >= 19 && pageFailures++ === 0) { await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "Temporary page failure" }) }); return; } const page = fixtureCards.filter((card) => card.statusId === statusId && !card.archived && card.position > cursor).sort((a, b) => a.position - b.position).slice(0, limit + 1); const more = page.length > limit; body = { items: more ? page.slice(0, limit) : page, nextCursor: more ? page[limit - 1].position : null }; }
    else if (path === "/boards/board-1/gantt") body = fixtureCards.filter((card) => !card.archived && (card.startDate || card.dueDate));
    else if (path === "/paths") body = [{ id: "path-1", name: "Product", color: "#12ab78", textColor: pathTextColor, status: "ACTIVE" }, { id: "path-2", name: "Research", color: "#3366cc", status: "ACTIVE" }, { id: "path-archived", name: "Archived path", color: "#999999", status: "ARCHIVED" }];
    else if (path === "/labels") body = new URL(request.url()).searchParams.get("scope") === "BOARD" ? boardLabels : [];
    else if (path === "/timers/current") body = runningTimer;
    else if (path === "/timers/draft") body = {};
    if (method === "POST" && path === "/timers") { const input = request.postDataJSON(); timerStarts.push(input); runningTimer = { id: "timer-1", ...input, startedAt: new Date().toISOString(), running: true }; body = runningTimer; }
    if (method === "POST" && path === "/timers/timer-1/stop") { body = { ...runningTimer, running: false }; runningTimer = null; }
    const cardRoute = path.match(/^\/boards\/board-1\/cards\/([^/]+)(?:\/(archive|restore|move))?$/);
    const routedCard = cardRoute && fixtureCards.find((card) => card.id === cardRoute[1]);
    if (method === "POST" && path === "/boards/board-1/cards") {
      const requestBody = request.postDataJSON();
      body = { ...requestBody, id: `card-${cards.length + 1}`, statusId: requestBody.statusId || "status-0", position: fixtureCards.filter((card) => card.statusId === (requestBody.statusId || "status-0")).length, archived: false, pathIds: [], labelIds: [] };
      fixtureCards.push(body);
    }
    if (method === "POST" && path === "/boards/board-1/archive") {
      boardArchiveRequests += 1;
      boardIsArchived = true;
      body = { ...board, archived: true };
    }
    if (method === "POST" && path === "/boards/board-1/restore") {
      boardIsArchived = false;
      body = { ...board, archived: false };
    }
    if (method === "PUT" && path === "/boards/board-1") {
      board.name = request.postDataJSON().name;
      body = { ...board };
    }
    if (method === "POST" && cardRoute?.[2] === "archive" && routedCard) {
      routedCard.archived = true; body = routedCard;
    }
    if (method === "POST" && cardRoute?.[2] === "restore" && routedCard) {
      routedCard.archived = false; body = routedCard;
    }
    if (method === "POST" && cardRoute?.[2] === "move" && routedCard) {
      cardMoveRequests += 1;
      if (failCardMoveOnce && cardMoveRequests === 1) {
        await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "Temporary move failure" }) });
        return;
      }
      const requestBody = request.postDataJSON();
      const previousStatusId = routedCard.statusId;
      const previousPosition = routedCard.position;
      const nextStatusId = requestBody.statusId;
      const nextPosition = requestBody.position;
      for (const sibling of fixtureCards) {
        if (sibling.id === routedCard.id || sibling.archived) continue;
        if (previousStatusId === nextStatusId && sibling.statusId === previousStatusId) {
          if (previousPosition < nextPosition && sibling.position > previousPosition && sibling.position <= nextPosition) sibling.position -= 1;
          else if (nextPosition < previousPosition && sibling.position >= nextPosition && sibling.position < previousPosition) sibling.position += 1;
        } else if (previousStatusId !== nextStatusId) {
          if (sibling.statusId === previousStatusId && sibling.position > previousPosition) sibling.position -= 1;
          else if (sibling.statusId === nextStatusId && sibling.position >= nextPosition) sibling.position += 1;
        }
      }
      routedCard.statusId = requestBody.statusId;
      routedCard.position = nextPosition;
      body = routedCard;
    }
    if (method === "PUT" && cardRoute && !cardRoute[2] && routedCard) {
      cardUpdateRequests += 1;
      if (failCardUpdateOnce && cardUpdateFailures++ === 0) {
        await route.fulfill({ status: failCardUpdateStatus, contentType: "application/json", body: JSON.stringify({ message: failCardUpdateStatus === 409 ? "Card changed elsewhere" : "Temporary failure" }) });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, delayCardUpdateMs || 100));
      Object.assign(routedCard, request.postDataJSON());
      body = routedCard;
    }
    if (method === "PUT" && path === "/boards/board-1/statuses/status-0") {
      fixtureStatuses[0].name = request.postDataJSON().name;
      body = fixtureStatuses[0];
    }
    const sortRoute = path.match(/^\/boards\/board-1\/statuses\/([^/]+)\/sort$/);
    if (method === "PUT" && sortRoute) {
      const status = fixtureStatuses.find((item) => item.id === sortRoute[1]);
      status.cardSort = request.postDataJSON().cardSort;
      sortRequests.push(`${status.id}:${status.cardSort}`);
      body = status;
    }
    if (method === "PUT" && path === "/boards/board-1/statuses/order") {
      const ids = request.postDataJSON().ids;
      fixtureStatuses.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).forEach((status, index) => { status.position = index; });
      body = fixtureStatuses;
    }
    if (method === "POST" && path === "/boards/board-1/statuses/status-0/archive") {
      fixtureStatuses[0].archived = true;
      fixtureCards.filter((card) => card.statusId === "status-0" && !card.archived).forEach((card, index) => { card.statusId = "status-1"; card.position = index; });
      body = {};
    }
    if (method === "POST" && path === "/boards/board-1/statuses/status-3/restore") {
      fixtureStatuses[3].archived = false;
      body = fixtureStatuses[3];
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/board?board=board-1&view=kanban`);
  await page.getByRole("heading", { name: "Boards" }).waitFor();
  return { context, page, getBoardArchiveRequests: () => boardArchiveRequests, getCardUpdateRequests: () => cardUpdateRequests, getCardMoveRequests: () => cardMoveRequests, getLazyPageRequests: () => lazyPageRequests, sortRequests, firstPageRequests, timerStarts };
}

const selectedTab = (page) => page.locator(".board-tab.selected");
// The view switch and the Manage boards gear sit in the toolbar on wide
// screens and in the board menu (the tab bar's More button) on phones.
async function boardAction(page, name) {
  const direct = page.getByRole("button", { name, exact: true });
  if (await direct.isVisible().catch(() => false)) return activate(direct);
  const ganttMenu = page.locator(".board-gantt-selector button.board-all-menu");
  if (await ganttMenu.isVisible().catch(() => false)) {
    await activate(ganttMenu);
    return activate(page.getByRole("menuitemradio", { name, exact: true }));
  }
  await activate(page.locator("button.board-tab-more"));
  await activate(page.locator('.board-more-menu [role^="menuitem"]', { hasText: new RegExp(`^${name}`) }));
}
// Card play buttons only show in the In Progress column (CT-06), so play tests put the card there.
const inProgressFixture = (t, width) => fixture(t, width, false, false, false, false, false, 409, false, 0, "status-2");

// The card editor saves itself without showing a status; wait for the save request instead.
const cardSaved = (page) => page.waitForResponse((response) => response.request().method() === "PUT" && /\/boards\/[^/]+\/cards\/[^/]+$/.test(new URL(response.url()).pathname));

// The card path picker is a Vuetify select: open it and pick an option by name.
async function pickCardPath(page, name) {
  await activate(page.locator(".card-editor .card-path-picker .v-field"));
  await activate(page.locator(".card-path-menu .v-list-item", { hasText: new RegExp(`^${name}$`) }));
  await page.locator(".card-path-menu").waitFor({ state: "detached" });
}
const cardPathText = (page) => page.locator(".card-editor .card-path-picker .v-select__selection-text").innerText().then((text) => text.trim());

// The card editor saves itself; closing it flushes the pending save.
async function closeCard(page) {
  await activate(page.getByRole("button", { name: "Close card" }));
  await page.locator(".card-editor").waitFor({ state: "detached" });
}

// Picks an inclusive range in the editor's date-range picker, paging months as needed.
async function pickCardDates(page, start, end) {
  await activate(page.getByRole("textbox", { name: "Card dates" }));
  for (const date of [start, end]) {
    const cell = page.locator(`.dp__menu [data-test-id="dp-${date}"]`).first();
    for (let step = 0; step < 24 && !(await cell.count()); step += 1) {
      const shown = (await page.locator(".dp__menu .dp__calendar_item").nth(15).getAttribute("data-test-id")).slice(3, 10);
      await activate(page.locator(".dp__menu").getByRole("button", { name: date.slice(0, 7) > shown ? "Next month" : "Previous month" }));
    }
    await activate(cell);
    if (start === end) break;
  }
  // Picking dates never closes the picker; OK confirms them.
  await activate(page.locator(".dp__menu").getByRole("button", { name: "OK" }));
  await page.locator(".dp__menu").waitFor({ state: "detached" });
}

// Status and archival are changed from inside the card editor.
async function setCardStatus(page, title, status) {
  await activate(page.locator(".board-card", { hasText: title }));
  const select = page.getByRole("combobox", { name: "Status" });
  const value = await select.locator("option").evaluateAll((options, label) => options.find((option) => option.textContent.trim() === label)?.value, status);
  if (value === undefined) throw new Error(`Status select does not contain ${status}`);
  await chooseNativeOption(select, value);
  await closeCard(page);
}
async function archiveCardFromEditor(page, title) {
  await activate(page.locator(".board-card", { hasText: title }));
  await activate(page.getByRole("button", { name: "Archive card" }));
  await activate(page.getByRole("alertdialog", { name: "Archive card?" }).getByRole("button", { name: "Archive" }));
  await page.locator(".card-editor").waitFor({ state: "detached" });
}

// Status management and board archival live in the board settings dialog,
// opened from the board's name in the Boards dialog behind the single gear.
async function openBoardSettings(page) {
  const name = (await page.locator(".board-tab.selected").innerText()).trim();
  await boardAction(page, "Manage boards");
  await activate(page.getByRole("dialog", { name: "Boards" }).getByRole("button", { name, exact: true }));
  const dialog = page.getByRole("dialog", { name: "Board settings" });
  await dialog.waitFor();
  return dialog;
}

// Archived items live on their own page, reached from the board footer.
async function openArchive(page) {
  const footer = page.locator("footer.board-footer");
  await footer.scrollIntoViewIfNeeded();
  await activate(footer.getByRole("link", { name: "Archived items" }));
  await page.getByRole("heading", { name: "Archive", exact: true }).waitFor();
}
async function restoreFromArchive(page, label) {
  await openArchive(page);
  await activate(page.getByRole("button", { name: `Restore ${label}` }));
  await page.getByRole("button", { name: `Restore ${label}` }).waitFor({ state: "detached" });
  await activate(page.getByRole("link", { name: "Back to board" }));
  await page.getByRole("heading", { name: "Boards" }).waitFor();
}

describe("board browser acceptance", { concurrency: 4 }, () => {
  it("does not expose board data before authentication", async (t) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 }, hasTouch: true });
    t.after(() => context.close());
    await requireTouchInput(t, context);
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/board`);
    await page.getByRole("heading", { name: "Sign in" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Boards" }).count(), 0);
  });

  it("renders the same dated card in Kanban and as a Gantt timeline bar", async (t) => {
    const { page } = await fixture(t);
    await boardAction(page, "Gantt");
    await page.getByRole("heading", { name: "Timeline" }).waitFor();
    const card = page.getByRole("button", { name: "Ship timeline", exact: true });
    await card.waitFor();
    assert.equal(await card.count(), 1);
    assert.match(await page.locator(".timeline-bar").innerText(), /Ship timeline/);
    assert.equal(new URL(page.url()).searchParams.get("view"), "gantt");
  });

  it("moves and resizes Gantt dates and marks today across the chart", async (t) => {
    const { page, getCardUpdateRequests } = await fixture(t, 1440);
    await boardAction(page, "Gantt");
    await page.locator(".timeline-card").waitFor();
    const line = await page.locator(".timeline-today-line").boundingBox();
    const chart = await page.locator(".timeline").boundingBox();
    assert.ok(line.height >= chart.height - 1);
    const drag = async (selector, days) => {
      const element = page.locator(selector);
      const box = await element.boundingBox();
      const day = await page.locator(".timeline-days span").first().boundingBox();
      const response = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/cards/card-1"));
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + days * day.width, box.y + box.height / 2, { steps: 6 });
      await page.mouse.up();
      const result = await response;
      await page.waitForFunction(() => document.querySelector('.timeline-card')?.getAttribute('aria-busy') === 'false');
      assert.equal(await page.getByRole("dialog").count(), 0);
      return result.request().postDataJSON();
    };
    let input = await drag(".timeline-bar", 2);
    assert.equal(input.startDate, dateOnly(2));
    assert.equal(input.dueDate, dateOnly(4));
    input = await drag(".timeline-resize:first-child", -1);
    assert.equal(input.startDate, dateOnly(1));
    assert.equal(input.dueDate, dateOnly(4));
    input = await drag(".timeline-resize:last-child", 2);
    assert.equal(input.dueDate, dateOnly(6));
    input = await drag(".timeline-resize:last-child", -1);
    assert.equal(input.dueDate, dateOnly(5));
    input = await drag(".timeline-resize:first-child", 1);
    assert.equal(input.startDate, dateOnly(2));
    const bar = page.locator(".timeline-bar");
    await bar.focus();
    let response = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/cards/card-1"));
    await page.keyboard.press("ArrowRight");
    input = (await response).request().postDataJSON();
    assert.equal(input.startDate, dateOnly(3));
    assert.equal(input.dueDate, dateOnly(6));
    await page.waitForFunction(() => document.querySelector('.timeline-card')?.getAttribute('aria-busy') === 'false');
    await bar.focus();
    response = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/cards/card-1"));
    await page.keyboard.press("Shift+ArrowLeft");
    input = (await response).request().postDataJSON();
    assert.equal(input.startDate, dateOnly(3));
    assert.equal(input.dueDate, dateOnly(5));
    assert.equal(getCardUpdateRequests(), 7);
    await page.locator(".timeline-bar").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
  });

  it("cancels a Gantt drag and restores dates after a failed save", async (t) => {
    const { page, getCardUpdateRequests } = await fixture(t, 1440, false, false, false, false, true, 503);
    await boardAction(page, "Gantt");
    await page.locator(".timeline-card").waitFor();
    const original = await page.locator(".timeline-card").getAttribute("style");
    const box = await page.locator(".timeline-bar").boundingBox();
    const day = await page.locator(".timeline-days span").first().boundingBox();
    const start = async () => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + day.width, box.y + box.height / 2, { steps: 5 });
    };
    await start();
    const captured = await page.locator(".timeline-bar").evaluate((element) => {
      const button = element;
      const pointerId = 1;
      const ownsCapture = button.hasPointerCapture(pointerId);
      if (ownsCapture) button.releasePointerCapture(pointerId);
      return ownsCapture;
    });
    assert.equal(captured, true, "The Gantt bar must own the active pointer before capture is lost");
    await page.mouse.up();
    assert.equal(getCardUpdateRequests(), 0, "Losing pointer capture cancels the pending date change");
    assert.equal(await page.locator(".timeline-card").getAttribute("style"), original);
    await start();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(getCardUpdateRequests(), 0);
    assert.equal(await page.locator(".timeline-card").getAttribute("style"), original);
    await start();
    await page.mouse.up();
    await page.locator(".timeline-track [role=status]").filter({ hasText: "Could not save dates" }).waitFor({ state: "attached" });
    assert.equal(getCardUpdateRequests(), 1);
    assert.equal(await page.locator(".timeline-card").getAttribute("style"), original);
    assert.equal(await page.getByRole("dialog").count(), 0);
  });

  it("writes the default timeline window into URL state when switching to Gantt", async (t) => {
    const { page } = await fixture(t);
    await boardAction(page, "Gantt");
    await page.getByRole("heading", { name: "Timeline" }).waitFor();
    const url = new URL(page.url());
    assert.equal(url.searchParams.get("view"), "gantt");
    assert.match(url.searchParams.get("from") || "", /^\d{4}-\d{2}-\d{2}$/);
    assert.match(url.searchParams.get("to") || "", /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(await page.getByRole("textbox", { name: "Timeline start date" }).inputValue(), url.searchParams.get("from"));
    assert.equal(await page.getByRole("textbox", { name: "Timeline end date" }).inputValue(), url.searchParams.get("to"));
  });

  it("restores Gantt date inputs when browser history changes the URL", async (t) => {
    const { page } = await fixture(t);
    await boardAction(page, "Gantt");
    const initialUrl = new URL(page.url());
    const initialFrom = initialUrl.searchParams.get("from");
    const initialTo = initialUrl.searchParams.get("to");
    await activate(page.getByRole("button", { name: "Next timeline window" }));
    await page.waitForFunction((previousFrom) => new URL(location.href).searchParams.get("from") !== previousFrom, initialFrom);
    await page.goBack();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "gantt");
    assert.equal(await page.getByRole("textbox", { name: "Timeline start date" }).inputValue(), initialFrom);
    assert.equal(await page.getByRole("textbox", { name: "Timeline end date" }).inputValue(), initialTo);
  });

  it("keeps Gantt date and window controls operable at phone width", async (t) => {
    const { page } = await fixture(t, 390);
    await boardAction(page, "Gantt");
    const controls = page.locator(".board-gantt-controls");
    await controls.waitFor();
    const names = ["Previous timeline window", "Timeline start date", "Today", "Timeline end date", "Next timeline window"];
    for (const name of names) {
      const control = page.getByRole(name.includes("date") ? "textbox" : "button", { name });
      await control.waitFor();
      assert.equal(await control.isVisible(), true, `${name} is visible at phone width`);
      const box = await control.boundingBox();
      const width = await page.evaluate(() => window.innerWidth);
      assert.ok(box.x >= 0 && box.x + box.width <= width, `${name} stays within the viewport`);
    }
    const before = new URL(page.url()).searchParams.get("from");
    await page.getByRole("button", { name: "Next timeline window" }).tap();
    await page.waitForFunction((previousFrom) => new URL(location.href).searchParams.get("from") !== previousFrom, before);
    await page.getByRole("button", { name: "Today", exact: true }).tap();
    const today = await page.evaluate(() => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; });
    assert.equal(await page.getByRole("textbox", { name: "Timeline start date" }).inputValue(), today);
  });

  it("removes an edited out-of-window card from Gantt but keeps it in Kanban", async (t) => {
    const { page } = await fixture(t);
    await boardAction(page, "Gantt");
    await activate(page.locator(".timeline-bar", { hasText: "Ship timeline" }));
    await pickCardDates(page, dateOnly(40), dateOnly(42));
    await closeCard(page);
    await page.getByRole("heading", { name: "Timeline" }).waitFor();
    await page.locator(".timeline-bar", { hasText: "Ship timeline" }).waitFor({ state: "detached" });
    assert.equal(await page.locator(".timeline-bar", { hasText: "Ship timeline" }).count(), 0);
    await boardAction(page, "Kanban");
    await page.getByRole("heading", { name: "Ship timeline" }).waitFor();
  });

  it("reconciles moved, archived, and restored cards between Kanban and Gantt", async (t) => {
    const { page } = await fixture(t);
    await boardAction(page, "Gantt");
    await boardAction(page, "Kanban");
    await setCardStatus(page, "Ship timeline", "Pending");
    await boardAction(page, "Gantt");
    await page.locator(".timeline-bar", { hasText: "Ship timeline" }).waitFor();

    await boardAction(page, "Kanban");
    await archiveCardFromEditor(page, "Ship timeline");
    await boardAction(page, "Gantt");
    await page.locator(".timeline-bar", { hasText: "Ship timeline" }).waitFor({ state: "detached" });

    await boardAction(page, "Kanban");
    const archiveLink = page.locator("footer.board-footer").getByRole("link", { name: "Archived items" });
    const archiveBounds = await archiveLink.boundingBox();
    const trackerBounds = await page.locator(".floating-tracker-host .floating-tracker-bar").boundingBox();
    assert.ok(archiveBounds && trackerBounds);
    assert.ok(
      archiveBounds.y + archiveBounds.height <= trackerBounds.y ||
        archiveBounds.y >= trackerBounds.y + trackerBounds.height,
      "The Archive action must stay outside the floating timer hit area",
    );
    await restoreFromArchive(page, "Ship timeline");
    await boardAction(page, "Gantt");
    await page.locator(".timeline-bar", { hasText: "Ship timeline" }).waitFor();
  });

  it("shows a newly created dated card after switching to Gantt", async (t) => {
    const { page } = await fixture(t);
    await activate(page.getByRole("button", { name: "Add card to Backlog" }));
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Timeline from Kanban");
    await pickCardDates(page, dateOnly(1), dateOnly(3));
    await closeCard(page);
    await boardAction(page, "Gantt");
    await page.locator(".timeline-bar", { hasText: "Timeline from Kanban" }).waitFor();
  });

  it("keeps one card present through edit, move, archive, and restore", async (t) => {
    const { page } = await fixture(t);
    await activate(page.locator(".board-card").first());
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Never disappears");
    await pickCardDates(page, dateOnly(), dateOnly(2));
    await closeCard(page);
    await page.getByRole("heading", { name: "Never disappears" }).waitFor();
    await setCardStatus(page, "Never disappears", "Pending");
    await page.locator(".kanban-column").nth(1).getByRole("heading", { name: "Never disappears" }).waitFor();
    await page.reload();
    const movedCard = page.locator(".kanban-column").nth(1).getByRole("heading", { name: "Never disappears" });
    await movedCard.waitFor();
    assert.equal(await page.locator(".kanban-column").first().getByRole("heading", { name: "Never disappears" }).count(), 0, "Reload keeps the card out of its previous status");
    assert.equal(await movedCard.count(), 1, "Reload keeps the card in exactly one destination status");
    await archiveCardFromEditor(page, "Never disappears");
    await restoreFromArchive(page, "Never disappears");
    await page.getByRole("heading", { name: "Never disappears" }).waitFor();
    await boardAction(page, "Gantt");
    await page.locator(".timeline-bar", { hasText: "Never disappears" }).waitFor();
    assert.equal(await page.locator(".timeline-bar", { hasText: "Never disappears" }).count() >= 1, true);
  });

  it("persists card path, priority, dates, and labels after reload", async (t) => {
    const { page } = await fixture(t, 1280);
    await activate(page.locator(".board-card").first());
    await pickCardPath(page, "Research");
    await page.getByRole("combobox", { name: "Priority" }).selectOption("LOW");
    await pickCardDates(page, dateOnly(4), dateOnly(6));
    const picker = page.locator(".card-labels-picker-wrap");
    await activate(picker.getByRole("button", { name: "Open label picker" }));
    const bug = page.locator(".label-picker-menu [role=option]").filter({ has: page.locator(".option-name", { hasText: "Bug" }) });
    await activate(bug);
    await page.keyboard.press("Escape");
    await closeCard(page);

    await page.reload();
    await activate(page.locator(".board-card", { hasText: "Ship timeline" }));
    assert.equal(await cardPathText(page), "Research");
    assert.equal(await page.getByRole("combobox", { name: "Priority" }).inputValue(), "LOW");
    const shownDate = (offset) => new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" }).format(new Date(`${dateOnly(offset)}T12:00:00Z`));
    assert.equal(await page.getByRole("textbox", { name: "Card dates" }).inputValue(), `${shownDate(4)} – ${shownDate(6)}`);
    await closeCard(page);
    await page.locator(".board-card .board-card-label", { hasText: "Bug" }).waitFor();
  });

  for (const width of [320, 390]) it(`keeps Kanban usable on mobile and passes axe checks (${width}px)`, async (t) => {
    const { page } = await fixture(t, width);
    await page.locator(".kanban-column").first().waitFor();
    assert.equal(await page.locator(".kanban-column").count(), 4);
    const touchActions = await page.locator(".kanban, .kanban-column").evaluateAll((elements) => elements.map((element) => getComputedStyle(element).touchAction));
    assert.ok(touchActions.every((value) => value === "manipulation"), `Kanban surfaces must allow pan gestures and pinch zoom (got ${touchActions.join(", ")})`);
    if (process.env.BOARD_BROWSER === "webkit") {
      const mobile = await page.evaluate(() => ({ userAgent: navigator.userAgent, devicePixelRatio: window.devicePixelRatio, touch: matchMedia("(pointer: coarse)").matches }));
      assert.match(mobile.userAgent, /iPhone/);
      assert.equal(mobile.devicePixelRatio, 3);
      assert.equal(mobile.touch, true);
    }
    assert.ok(await page.locator(".kanban").evaluate((element) => element.scrollWidth >= element.clientWidth));
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));
  });

  it("passes axe checks on the desktop board layout", async (t) => {
    const { page } = await fixture(t, 1280);
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));
  });

  it("passes axe checks on the mobile Gantt layout", async (t) => {
    const { page } = await fixture(t, 390);
    await boardAction(page, "Gantt");
    await page.getByRole("heading", { name: "Timeline" }).waitFor();
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));
  });

  it("passes axe checks on the desktop Gantt layout", async (t) => {
    const { page } = await fixture(t, 1280);
    await boardAction(page, "Gantt");
    await page.getByRole("heading", { name: "Timeline" }).waitFor();
    await page.getByLabel("Timeline start date").fill("2020-01-01");
    await page.getByLabel("Timeline end date").fill("2020-01-07");
    await activate(page.getByRole("button", { name: "Today", exact: true }));
    const today = await page.evaluate(() => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; });
    assert.equal(await page.getByLabel("Timeline start date").inputValue(), today);
    const end = new Date(`${today}T12:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 6);
    assert.equal(await page.getByLabel("Timeline end date").inputValue(), end.toISOString().slice(0, 10));
    await page.waitForFunction((date) => new URL(location.href).searchParams.get("from") === date, today);
    assert.equal(await page.getByText("The timeline uses the same active cards as Kanban. Date ranges are inclusive.").count(), 0);
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));
  });

  it("captures disposable Kanban and Gantt screenshots without repository artifacts", async (t) => {
    const { page } = await fixture(t, 390);
    const kanbanPath = join(screenshotDir, "kanban-mobile.png");
    const ganttPath = join(screenshotDir, "gantt-mobile.png");
    await page.screenshot({ path: kanbanPath, fullPage: true });
    await boardAction(page, "Gantt");
    await page.getByRole("heading", { name: "Timeline" }).waitFor();
    await page.screenshot({ path: ganttPath, fullPage: true });
    assert.equal(existsSync(kanbanPath), true);
    assert.equal(existsSync(ganttPath), true);
  });

  it("frames the card and its editor with the path color", async (t) => {
    const { page } = await fixture(t);
    const edges = (locator) => locator.evaluate((element) => { const style = getComputedStyle(element); return [style.borderTopColor, style.borderLeftColor, style.borderTopWidth, style.borderLeftWidth]; });
    assert.deepEqual(await edges(page.locator(".board-card").first()), ["rgb(18, 171, 120)", "rgb(18, 171, 120)", "6px", "6px"]);
    await activate(page.locator(".board-card").first());
    // A card carries one path, so the editor offers a single-select Vuetify dropdown.
    assert.equal(await page.locator('.card-editor select[name="cardPaths"]').count(), 0, "The path picker is not a native select");
    assert.equal(await cardPathText(page), "Product");
    assert.deepEqual((await edges(page.locator(".card-editor"))).slice(0, 2), ["rgb(18, 171, 120)", "rgb(18, 171, 120)"]);
    await activate(page.locator(".card-editor .card-path-picker .v-field"));
    await page.locator(".card-path-menu .v-list-item").first().waitFor();
    assert.deepEqual((await page.locator(".card-path-menu .v-list-item-title").allInnerTexts()).map((name) => name.trim()), ["No path", "Product", "Research"]);
    await page.keyboard.press("Escape");
    await page.locator(".card-path-menu").waitFor({ state: "detached" });
    await pickCardPath(page, "Research");
    assert.equal(await cardPathText(page), "Research");
    await closeCard(page);
  });

  it("does not expose archived paths or deleted BOARD labels in the editor", async (t) => {
    const { page } = await fixture(t);
    await activate(page.locator(".board-card").first());
    await activate(page.locator(".card-editor .card-path-picker .v-field"));
    await page.locator(".card-path-menu .v-list-item").first().waitFor();
    assert.equal(await page.locator(".card-path-menu .v-list-item", { hasText: "Archived path" }).count(), 0);
    await page.keyboard.press("Escape");
    await page.locator(".card-path-menu").waitFor({ state: "detached" });
    await activate(page.locator(".card-labels-picker-wrap").getByRole("button", { name: "Open label picker" }));
    const options = (await page.locator(".label-picker-menu .option-name").allInnerTexts()).map((name) => name.trim());
    assert.deepEqual(options.sort(), boardLabels.map((label) => label.name).sort(), "Only the live BOARD labels are offered");
  });

  it("restores board route state through browser history", async (t) => {
    const { page } = await fixture(t, 800);
    await boardAction(page, "Gantt");
    await page.goBack();
    assert.equal(new URL(page.url()).searchParams.get("view"), "kanban");
    await page.goForward();
    assert.equal(new URL(page.url()).searchParams.get("view"), "gantt");
  });

  // BS-01
  it("resolves an invalid board query to the All boards view", async (t) => {
    const { page } = await fixture(t);
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/board?board=missing-board&view=kanban`);
    await page.getByRole("heading", { name: "Boards" }).waitFor();
    await page.waitForURL((url) => url.searchParams.get("board") === "all");
    assert.equal(await page.getByRole("button", { name: "All boards" }).getAttribute("aria-current"), "true");
    await page.getByRole("alert").filter({ hasText: "The requested board is unavailable. Showing All boards." }).waitFor();
  });

  it("shows an explicit empty state for an archived board query with no active boards", async (t) => {
    const { page } = await fixture(t, 390, false, false, false, true);
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/board?board=archived-board&view=kanban`);
    await page.getByRole("heading", { name: "Create your first board" }).waitFor();
    assert.equal(await page.locator(".board-card").count(), 0);
  });

  it("restores an archived board and selects its cards", async (t) => {
    const { page } = await fixture(t, 390, false, false, false, true);
    await openArchive(page);
    await activate(page.getByRole("button", { name: "Restore Product board" }));
    await activate(page.getByRole("link", { name: "Back to board" }));
    await page.getByRole("heading", { name: "Boards" }).waitFor();
    await selectedTab(page).waitFor();
    assert.equal(await selectedTab(page).textContent(), "Product");
    await page.getByRole("heading", { name: "Ship timeline" }).waitFor();
  });

  it("opens a new-board dialog from the Boards dialog and returns there on Escape", async (t) => {
    const { page } = await fixture(t);
    const boardMenu = page.getByRole("button", { name: "Board menu", exact: true });
    assert.equal(await page.getByRole("textbox", { name: "New board name" }).count(), 0, "No inline board input on the page");
    assert.equal(await page.getByRole("button", { name: "Add board" }).count(), 0, "No Add board button on the page");
    await activate(page.getByRole("button", { name: "Board menu", exact: true }));
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    const manager = page.getByRole("dialog", { name: "Boards" });
    await activate(manager.getByRole("button", { name: "Add board" }));
    const dialog = page.getByRole("dialog", { name: "New board" });
    await dialog.waitFor();
    assert.equal(await manager.count(), 0, "The Boards dialog gives way to New board");
    assert.equal(await dialog.getByRole("textbox", { name: "New board name" }).evaluate((input) => document.activeElement === input), true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await manager.waitFor();
    assert.equal(await manager.getByRole("button", { name: "Add board" }).evaluate((button) => document.activeElement === button), true);
    await page.keyboard.press("Escape");
    await manager.waitFor({ state: "detached" });
    const active = await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className || ""}`);
    assert.equal(await boardMenu.evaluate((button) => document.activeElement === button), true, `Closing the Boards dialog returns focus to its menu trigger; active=${active}`);
  });

  it("closes the Boards manager when its backdrop is activated", async (t) => {
    const { page } = await fixture(t);
    await boardAction(page, "Manage boards");
    const manager = page.getByRole("dialog", { name: "Boards" });
    await manager.waitFor();
    await activate(page.locator(".dialog-backdrop"), { position: { x: 8, y: 8 } });
    await manager.waitFor({ state: "detached" });
  });

  it("keeps archive confirmation open when its backdrop is activated", async (t) => {
    const { page } = await fixture(t);
    await activate(page.locator(".board-card", { hasText: "Ship timeline" }));
    await activate(page.getByRole("button", { name: "Archive card" }));
    const confirmation = page.getByRole("alertdialog", { name: "Archive card?" });
    await confirmation.waitFor();
    await activate(page.locator(".dialog-backdrop.confirm-layer"), { position: { x: 8, y: 8 } });
    await confirmation.waitFor();
  });

  it("cancels card archive confirmation without archiving the card", async (t) => {
    const { page } = await fixture(t);
    await activate(page.locator(".board-card", { hasText: "Ship timeline" }));
    await activate(page.getByRole("button", { name: "Archive card" }));
    const confirmation = page.getByRole("alertdialog", { name: "Archive card?" });
    await confirmation.waitFor();
    await activate(confirmation.getByRole("button", { name: "Cancel" }));
    await confirmation.waitFor({ state: "detached" });
    assert.equal(await page.locator(".board-card", { hasText: "Ship timeline" }).count(), 1);
  });

  it("renames the selected board from board settings, without losing its active view", async (t) => {
    const { page } = await fixture(t);
    await activate(selectedTab(page));
    assert.equal(await page.getByRole("textbox", { name: "Board name", exact: true }).count(), 0, "A tab click must not start a rename");
    const settings = await openBoardSettings(page);
    await settings.getByRole("textbox", { name: "Name", exact: true }).fill("Renamed board");
    await settings.getByRole("textbox", { name: "Name", exact: true }).press("Enter");
    await activate(settings.getByRole("button", { name: "Done", exact: true }));
    await selectedTab(page).filter({ hasText: /^Renamed board$/ }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("board"), "board-1");
    assert.equal(new URL(page.url()).searchParams.get("view"), "kanban");
    assert.equal(await page.getByRole("heading", { name: "Ship timeline" }).count(), 1);
  });

  it("creates a blank-title card from a column and edits it in a flat editor", async (t) => {
    const { page } = await fixture(t);
    assert.equal(await page.getByRole("textbox", { name: "New card title" }).count(), 0, "No page-level add-card input");
    await activate(page.getByRole("button", { name: "Add card to Pending" }));
    await page.locator(".kanban-column", { hasText: "Pending" }).locator('.board-card[aria-label="Untitled card"]').waitFor();
    assert.equal(await page.getByText("Untitled card").count(), 0, "No visible Untitled card placeholder");
    const editor = page.getByRole("dialog", { name: "Edit card" });
    assert.equal(await editor.locator("h2").count(), 0, "No Edit card heading");
    assert.equal(await editor.locator("label", { hasText: /^(Title|Body)$/ }).count(), 0, "Title and body are unlabelled");
    assert.equal(await editor.getByRole("button", { name: /Save card|Cancel/ }).count(), 0, "Edits save themselves");
    assert.equal(await editor.locator(".ProseMirror").count(), 1);
    assert.equal(await editor.getByRole("combobox", { name: "Status" }).inputValue(), "status-1");

    await closeCard(page);
    const untitledCard = page.locator('.kanban-column .board-card[aria-label="Untitled card"]');
    const openUntitled = untitledCard.getByRole("button", { name: "Open untitled card" });
    await openUntitled.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: "Edit card" }).waitFor();
  });

  it("autosaves edits and closes with Cmd/Ctrl+Enter from the body", async (t) => {
    const { page, getCardUpdateRequests } = await fixture(t);
    await page.evaluate(() => {
      window.__boardUnhandledRejections = [];
      window.addEventListener("unhandledrejection", (event) => window.__boardUnhandledRejections.push(String(event.reason?.message || event.reason)));
    });
    await activate(page.locator(".board-card").first());
    const saved = cardSaved(page);
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Saved by itself");
    await saved;
    assert.equal(getCardUpdateRequests(), 1, "Rapid typing coalesces into one save");
    await page.getByRole("heading", { name: "Saved by itself" }).waitFor();

    await activate(page.locator(".card-editor .ProseMirror"));
    await page.keyboard.type("Body line");
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.locator(".card-editor").waitFor({ state: "detached" });
    assert.equal(getCardUpdateRequests(), 2, "Closing flushes the pending body edit");
    const unhandled = await page.evaluate(() => window.__boardUnhandledRejections);
    assert.deepEqual(unhandled, [], `Closing through overlapping keyboard handlers does not reject (${unhandled})`);
  });

  it("uses the note body line height and paragraph spacing in the card body", async (t) => {
    const { page } = await fixture(t);
    await activate(page.locator(".board-card").first());
    await activate(page.locator(".card-editor .ProseMirror"));
    await page.keyboard.type("First line");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Second line");
    const [lineHeight, fontSize, marginTop, marginBottom] = await page.locator(".card-editor .ProseMirror p").first().evaluate((element) => { const style = getComputedStyle(element); return [style.lineHeight, style.fontSize, style.marginTop, style.marginBottom].map(parseFloat); });
    // RT-06: Enter starts a paragraph that sits as close as a Shift+Enter line.
    assert.ok(Math.abs(lineHeight / fontSize - 1.35) < 0.02, `line-height ratio ${lineHeight / fontSize}`);
    assert.equal(marginTop, 0);
    assert.equal(marginBottom, 0);
    const [first, second] = await page.locator(".card-editor .ProseMirror p").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
    assert.ok(Math.abs(second - first - lineHeight) < 1, `Paragraphs are one line apart (${second - first}px)`);
  });

  // RT-07
  it("starts the card body's first line at the top for every block type", async (t) => {
    const { page } = await fixture(t);
    await activate(page.locator(".board-card").first());
    const body = page.locator(".card-editor .ProseMirror");
    for (const [block, shortcut] of [["P", ""], ["H1", "# "], ["H2", "## "], ["H3", "### "], ["UL", "- "], ["OL", "1. "], ["BLOCKQUOTE", "> "]]) {
      await activate(body);
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Delete");
      await page.keyboard.type(`${shortcut}Text`);
      const [tag, hostTop, bodyTop, paddingTop, blockTop] = await body.evaluate((element) => [element.firstElementChild.tagName, element.closest(".card-body-editor").getBoundingClientRect().top, element.getBoundingClientRect().top, parseFloat(getComputedStyle(element).paddingTop), element.firstElementChild.getBoundingClientRect().top]);
      assert.equal(tag, block, `"${shortcut}" starts a ${block}`);
      assert.ok(Math.abs(bodyTop - hostTop) < 1, `The editable area fills the text box from its top (${bodyTop - hostTop}px)`);
      assert.equal(paddingTop, 6, "Cards use the shared body top padding");
      assert.ok(Math.abs(blockTop - bodyTop - paddingTop) < 1, `A first ${block} adds no top gap (${blockTop - bodyTop}px)`);
    }
  });

  // RT-03, RT-05
  it("formats a card body from the toolbar on desktop and phone", async (t) => {
    for (const width of [1280, 390, 320]) {
      const { page } = await fixture(t, width);
      await activate(page.locator(".board-card").first());
      const body = page.locator(".card-editor .ProseMirror");
      const toolbar = page.getByRole("toolbar", { name: "Formatting" });
      await toolbar.waitFor();
      const [bodyBox, toolbarBox] = [await page.locator(".card-editor .card-body-editor").boundingBox(), await toolbar.boundingBox()];
      assert.ok(toolbarBox.y >= bodyBox.y + bodyBox.height - toolbarBox.height - 1 && toolbarBox.y + toolbarBox.height <= bodyBox.y + bodyBox.height + 1, `${width}px: the toolbar sits at the bottom of the text box`);
      // The dialog focuses its title on open; wait for the body to hold focus before typing.
      await page.getByRole("textbox", { name: "Title", exact: true }).evaluate((element) => element === document.activeElement || new Promise((resolve) => element.addEventListener("focus", resolve, { once: true })));
      await activate(body);
      await page.waitForFunction(() => Boolean(document.activeElement?.closest(".card-editor .ProseMirror")));
      if (width <= 390) {
        // On a phone, tap Bold at the caret before typing instead of selecting
        // existing text with a mouse drag or a keyboard selection.
        const saved = cardSaved(page);
        await activate(toolbar.getByRole("button", { name: "Bold" }));
        await page.keyboard.type("Make this bold");
        await saved;
      } else {
        const saved = cardSaved(page);
        await page.keyboard.type("Make this bold");
        await saved;
        const line = await body.getByText("Make this bold").boundingBox();
        await page.mouse.move(line.x + 1, line.y + line.height / 2);
        await page.mouse.down();
        await page.mouse.move(line.x + line.width + 20, line.y + line.height / 2, { steps: 5 });
        await page.mouse.up();
        await page.waitForFunction(() => { const selection = document.querySelector(".card-editor .ProseMirror").editor.state.selection; return selection.to - selection.from === "Make this bold".length; });
        await activate(toolbar.getByRole("button", { name: "Bold" }));
      }
      await body.locator("strong", { hasText: "Make this bold" }).waitFor();
      assert.equal(await toolbar.getByRole("button", { name: "Bold" }).getAttribute("aria-pressed"), "true");
      await activate(toolbar.getByRole("button", { name: /^Text style/ }));
      await activate(page.locator(".rich-text-style-menu").getByRole("menuitemradio", { name: "Heading 2" }));
      await body.locator("h2", { hasText: "Make this bold" }).waitFor();
      const heights = await toolbar.locator("button").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
      if (width === 390) assert.ok(heights.every((height) => height >= 44), `Touch targets are 44px (${heights})`);
      const tops = await toolbar.locator("button").evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
      assert.ok(tops.every((top) => top === tops[0]), `${width}px: one row of controls`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${width}px: the page does not scroll sideways`);
      assert.ok(await page.locator(".card-editor").evaluate((element) => element.scrollWidth <= element.clientWidth), `${width}px: the dialog does not overflow`);
      await closeCard(page);
    }
  });

  // Clicking Checklist used to freeze the page.
  it("turns a card body line into a checklist from the toolbar", async (t) => {
    const { page } = await fixture(t, 1280);
    await activate(page.locator(".board-card").first());
    const body = page.locator(".card-editor .ProseMirror");
    const toolbar = page.getByRole("toolbar", { name: "Formatting" });
    await toolbar.waitFor();
    await page.getByRole("textbox", { name: "Title", exact: true }).evaluate((element) => element === document.activeElement || new Promise((resolve) => element.addEventListener("focus", resolve, { once: true })));
    await activate(body);
    await page.waitForFunction(() => Boolean(document.activeElement?.closest(".card-editor .ProseMirror")));
    await page.keyboard.type("Buy milk");
    await activate(toolbar.getByRole("button", { name: "Checklist" }), { timeout: 5000 });
    const responsive = await Promise.race([page.evaluate(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 3000))]);
    assert.ok(responsive, "The page must stay responsive after clicking Checklist");
    await body.locator("ul[data-type='taskList'] li", { hasText: "Buy milk" }).waitFor({ timeout: 3000 });
    assert.equal(await toolbar.getByRole("button", { name: "Checklist" }).getAttribute("aria-pressed"), "true");
    await page.keyboard.type(" today");
    await body.locator("ul[data-type='taskList'] li", { hasText: "Buy milk today" }).waitFor({ timeout: 3000 });
  });

  it("shows the Archived items link without a border", async (t) => {
    const { page } = await fixture(t, 1280);
    const link = page.locator("footer.board-footer").getByRole("link", { name: "Archived items" });
    await link.waitFor();
    const borders = await link.evaluate((element) => { const style = getComputedStyle(element); return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]; });
    assert.deepEqual(borders, ["0px", "0px", "0px", "0px"]);
  });

  it("keeps the date picker open until OK and shows a single confirmed day once", async (t) => {
    const { page } = await fixture(t, 1280);
    await activate(page.locator(".board-card").first());
    const day = dateOnly(5);
    await activate(page.getByRole("textbox", { name: "Card dates" }));
    const cell = page.locator(`.dp__menu [data-test-id="dp-${day}"]`).first();
    if (!(await cell.count())) await activate(page.locator(".dp__menu").getByRole("button", { name: "Next month" }));
    await activate(cell);
    await activate(cell);
    assert.equal(await page.locator(".dp__menu").count(), 1, "Picking a range leaves the picker open");
    const okBox = await page.locator(".dp__menu").getByRole("button", { name: "OK" }).boundingBox();
    assert.ok(okBox.height >= 32 && okBox.width >= 44, `OK is a comfortable target (${okBox.width}x${okBox.height})`);
    await activate(page.locator(".dp__menu").getByRole("button", { name: "OK" }));
    await page.locator(".dp__menu").waitFor({ state: "detached" });
    const input = page.getByRole("textbox", { name: "Card dates" });
    assert.doesNotMatch(await input.inputValue(), /–/, "A single day is not shown as a range");

    await activate(input);
    await page.locator(".dp__menu").waitFor();
    const body = page.locator(".card-body-editor");
    const box = await body.boundingBox();
    await activate(body, { position: { x: box.width - 20, y: box.height - 20 } });
    await page.locator(".dp__menu").waitFor({ state: "detached" });
    assert.equal(await page.locator(".card-editor").count(), 1, "An outside click closes only the picker");
  });

  it("confirms a single picked day without expecting a range end", async (t) => {
    const { page } = await fixture(t, 1280);
    await activate(page.locator(".board-card").first());
    const day = dateOnly(6);
    await activate(page.getByRole("textbox", { name: "Card dates" }));
    const cell = page.locator(`.dp__menu [data-test-id="dp-${day}"]`).first();
    if (!(await cell.count())) await activate(page.locator(".dp__menu").getByRole("button", { name: "Next month" }));
    await activate(cell);
    const saved = cardSaved(page);
    await activate(page.locator(".dp__menu").getByRole("button", { name: "OK" }));
    await page.locator(".dp__menu").waitFor({ state: "detached" });
    await saved;
    await closeCard(page);
    const [, month, date] = day.split("-").map(Number);
    const label = `${date} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1]}`;
    await page.locator(".board-card .card-dates", { hasText: new RegExp(`^${label}`) }).first().waitFor();
    assert.doesNotMatch(await page.locator(".board-card .card-dates").first().textContent(), /–/);
  });

  it("keeps the card title at the top of the editor, level with the close button", async (t) => {
    const { page } = await fixture(t, 1280);
    await activate(page.locator(".board-card").first());
    const editor = page.locator(".card-editor");
    await editor.waitFor();
    assert.equal(await editor.evaluate((element) => getComputedStyle(element).paddingTop), "0px");
    const box = await editor.boundingBox();
    const title = await page.getByRole("textbox", { name: "Title", exact: true }).boundingBox();
    const close = await page.getByRole("button", { name: "Close card" }).boundingBox();
    assert.ok(title.y - box.y <= 12, `Title starts near the top (${title.y - box.y}px)`);
    assert.ok(Math.abs(title.y + title.height / 2 - (close.y + close.height / 2)) <= 2, "Close is vertically centred on the title");
    assert.ok(close.x > title.x + title.width - 1, "Close sits to the right of the title");
  });

  // CT-04
  it("starts a session from a card and hides every play button", async (t) => {
    const { page, timerStarts } = await inProgressFixture(t, 1280);
    const play = page.locator(".board-card").first().getByRole("button", { name: "Start a session for Ship timeline" });
    await play.waitFor();
    const card = await page.locator(".board-card").first().boundingBox();
    const box = await play.boundingBox();
    assert.ok(box.x + box.width >= card.x + card.width - 16 && box.y <= card.y + 16, "The play button sits at the card's top right");
    await activate(play);
    await page.locator(".board-card-play").first().waitFor({ state: "hidden" });
    assert.deepEqual(timerStarts, [{ pathId: "path-1", labelIds: ["label-design", "label-docs", "label-research", "label-backend", "label-frontend", "label-ops"], description: "Ship timeline" }]);
    assert.equal(await page.locator(".card-editor").count(), 0, "Starting a session does not open the card");
    await page.getByRole("button", { name: "Stop timer" }).waitFor();

    await activate(page.getByRole("button", { name: "Stop timer" }));
    await play.waitFor();
    await activate(page.locator(".board-card").first());
    const header = page.locator(".card-editor-header");
    assert.deepEqual(await header.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))), ["Start a session for Ship timeline", "Close card"]);
  });

  it("keeps card timer actions at 44px on phones", async (t) => {
    const { page } = await inProgressFixture(t, 390);
    const boardPlay = page.locator(".kanban .board-card-play").first();
    const boardBox = await boardPlay.boundingBox();
    assert.ok(boardBox.width >= 44 && boardBox.height >= 44, `The card timer action is a 44px phone target (${boardBox.width}×${boardBox.height})`);
    await activate(page.locator(".board-card").first());
    const editorPlay = page.locator(".card-editor-header .board-card-play");
    const editorBox = await editorPlay.boundingBox();
    assert.ok(editorBox.width >= 44 && editorBox.height >= 44, `The editor timer action is a 44px phone target (${editorBox.width}×${editorBox.height})`);
    const undersizedButtons = await page.locator(".card-editor button").evaluateAll((buttons) => buttons.filter((button) => {
      const box = button.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44);
    }).map((button) => ({ label: button.getAttribute("aria-label") || button.title || button.textContent.trim(), width: Math.round(button.getBoundingClientRect().width), height: Math.round(button.getBoundingClientRect().height) })));
    assert.deepEqual(undersizedButtons, [], `Visible card editor buttons are at least 44px (${JSON.stringify(undersizedButtons)})`);
    await closeCard(page);
  });

  for (const width of [320, 390]) it(`fills the portrait visual viewport with the phone card editor (${width}px)`, async (t) => {
    const { page } = await fixture(t, width);
    await page.locator(".board-card").first().tap();
    const editor = page.locator(".card-editor");
    await editor.waitFor();
    const viewportHeight = await page.evaluate(() => window.visualViewport?.height || window.innerHeight);
    const editorBox = await editor.boundingBox();
    assert.ok(Math.abs(editorBox.height - viewportHeight) < 2, `${width}px portrait editor fills the visual viewport (${editorBox.height}px of ${viewportHeight}px)`);
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, `${width}px card editor axe violations: ${results.violations.map((item) => item.id).join(", ")}`);
  });

  it("keeps Kanban and the card editor usable in phone landscape", async (t) => {
    const { page } = await fixture(t, 390);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => window.innerWidth === 844 && window.innerHeight === 390);
    await page.waitForTimeout(50);
    const kanbanBox = await page.locator(".kanban").boundingBox();
    assert.ok(kanbanBox.y + kanbanBox.height <= 390, `Kanban stays within the short landscape viewport (${kanbanBox.y + kanbanBox.height}px)`);
    const boardTargets = await page.locator(".board-tabs button, .column-tools button").evaluateAll((buttons) => buttons.filter((button) => button.getClientRects().length).map((button) => ({ label: button.getAttribute("aria-label") || button.textContent.trim(), width: Math.round(button.getBoundingClientRect().width), height: Math.round(button.getBoundingClientRect().height) })));
    assert.ok(boardTargets.length > 0 && boardTargets.every((target) => target.width >= 44 && target.height >= 44), `Landscape board buttons keep 44px targets (${JSON.stringify(boardTargets)})`);
    const firstColumn = page.locator(".kanban-column").first();
    const firstCard = firstColumn.locator(".board-card").first();
    await firstCard.scrollIntoViewIfNeeded();
    const firstCardBounds = await firstCard.boundingBox();
    assert.ok(firstCardBounds);
    const centerHit = await page.evaluate(({ x, y }) => {
      const card = document.querySelector(".kanban-column .board-card");
      const hit = document.elementFromPoint(x, y);
      return { card: card?.outerHTML.slice(0, 180), hit: hit?.outerHTML.slice(0, 180), insideCard: Boolean(card && hit && card.contains(hit)) };
    }, { x: firstCardBounds.x + firstCardBounds.width / 2, y: firstCardBounds.y + firstCardBounds.height / 2 });
    const landscapeBounds = {
      card: firstCardBounds,
      kanban: await page.locator(".kanban").boundingBox(),
      footer: await page.locator(".board-footer").boundingBox(),
      tracker: await page.locator(".floating-tracker-host").boundingBox(),
    };
    assert.ok(centerHit.insideCard, `Card center should receive the tap (${JSON.stringify({ centerHit, landscapeBounds })})`);
    await firstCard.tap();
    const editor = page.locator(".card-editor");
    const editorBox = await editor.boundingBox();
    assert.ok(Math.abs(editorBox.height - 390) < 2, `The landscape card editor fills the visible height (${editorBox.height}px)`);
    const undersizedButtons = await editor.locator("button").evaluateAll((buttons) => buttons.filter((button) => {
      const box = button.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44);
    }).map((button) => ({ label: button.getAttribute("aria-label") || button.title || button.textContent.trim(), width: Math.round(button.getBoundingClientRect().width), height: Math.round(button.getBoundingClientRect().height) })));
    assert.deepEqual(undersizedButtons, [], `Landscape card-editor buttons are at least 44px (${JSON.stringify(undersizedButtons)})`);
    const undersizedFields = await editor.locator(".card-path-picker .v-field, .meta-field, .meta-dates .dp__input, .card-labels-picker-wrap .label-picker-control").evaluateAll((fields) => fields.filter((field) => {
      const box = field.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44);
    }).map((field) => ({ label: field.getAttribute("aria-label") || field.className, width: Math.round(field.getBoundingClientRect().width), height: Math.round(field.getBoundingClientRect().height) })));
    assert.deepEqual(undersizedFields, [], `Landscape card-editor fields keep 44px targets (${JSON.stringify(undersizedFields)})`);
    assert.ok(editorBox.y >= 0 && editorBox.y + editorBox.height <= 390, "The editor remains inside the landscape viewport");
    await page.screenshot({ path: join(screenshotDir, "card-editor-phone-landscape.png") });
    await editor.locator(".ProseMirror").tap();
    await page.setViewportSize({ width: 844, height: 260 });
    await page.waitForFunction(() => {
      const dialog = document.querySelector(".card-editor");
      return dialog && Math.abs(dialog.getBoundingClientRect().height - (window.visualViewport?.height || window.innerHeight)) < 2;
    });
    const keyboardEditor = await editor.boundingBox();
    const keyboardFooter = await editor.locator(".card-editor-footer").boundingBox();
    const keyboardBody = await editor.locator(".card-body-editor").boundingBox();
    assert.ok(keyboardEditor.y >= 0 && keyboardEditor.y + keyboardEditor.height <= 260, "The editor follows the reduced landscape visual viewport");
    assert.ok(keyboardFooter.y + keyboardFooter.height <= keyboardEditor.y + keyboardEditor.height, "The editor metadata controls remain visible above the keyboard");
    assert.ok(keyboardBody.height >= 40, `The body editor retains a scrollable area (${keyboardBody.height}px)`);
    await closeCard(page);
  });

  it("keeps the board and editor usable in compact phone landscape (667×375)", async (t) => {
    const { page } = await fixture(t, 390);
    await page.setViewportSize({ width: 667, height: 375 });
    await page.waitForFunction(() => window.innerWidth === 667 && window.innerHeight === 375);
    await page.waitForTimeout(50);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "The compact landscape page has no horizontal overflow");
    const kanbanBox = await page.locator(".kanban").boundingBox();
    assert.ok(kanbanBox.y + kanbanBox.height <= 375, `Kanban stays inside the compact landscape viewport (${kanbanBox.y + kanbanBox.height}px)`);
    await page.locator(".board-card").first().tap();
    const editor = page.locator(".card-editor");
    let editorBox = await editor.boundingBox();
    assert.ok(Math.abs(editorBox.height - 375) < 2, `The editor fills compact landscape height (${editorBox.height}px)`);
    const undersizedButtons = await editor.locator("button").evaluateAll((buttons) => buttons.filter((button) => {
      const box = button.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44);
    }).map((button) => button.getAttribute("aria-label") || button.title || button.textContent.trim()));
    assert.deepEqual(undersizedButtons, [], `Compact landscape editor buttons keep 44px targets (${undersizedButtons.join(", ")})`);
    await editor.locator(".ProseMirror").tap();
    await page.setViewportSize({ width: 667, height: 260 });
    await page.waitForFunction(() => {
      const dialog = document.querySelector(".card-editor");
      return dialog && Math.abs(dialog.getBoundingClientRect().height - (window.visualViewport?.height || window.innerHeight)) < 2;
    });
    editorBox = await editor.boundingBox();
    const footerBox = await editor.locator(".card-editor-footer").boundingBox();
    const bodyBox = await editor.locator(".card-body-editor").boundingBox();
    assert.ok(editorBox.y >= 0 && editorBox.y + editorBox.height <= 260, "The editor stays within the keyboard-sized viewport");
    assert.ok(footerBox.y + footerBox.height <= editorBox.y + editorBox.height, "Metadata controls remain visible above the keyboard");
    assert.ok(bodyBox.height >= 40, `The body retains a usable scroll area (${bodyBox.height}px)`);
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, `Compact landscape editor axe violations: ${results.violations.map((item) => item.id).join(", ")}`);
  });

  // CT-08
  it("moves a card to In Progress when a session starts from its editor", async (t) => {
    const { page, timerStarts } = await fixture(t, 1280);
    const card = page.locator(".board-card", { hasText: "Ship timeline" });
    assert.equal(await card.evaluate((element) => element.closest(".kanban-column").querySelector("h2").textContent.trim()), "Backlog");
    await activate(card);
    await activate(page.locator(".card-editor-header").getByRole("button", { name: "Start a session for Ship timeline" }));
    await page.getByRole("button", { name: "Stop timer" }).waitFor();
    await page.getByRole("combobox", { name: "Status" }).locator("option:checked", { hasText: "In Progress" }).waitFor({ state: "attached" });
    await closeCard(page);
    await page.locator(".kanban-column", { has: page.locator("h2", { hasText: /^In Progress$/ }) }).locator(".board-card", { hasText: "Ship timeline" }).waitFor();
    assert.deepEqual(timerStarts, [{ pathId: "path-1", labelIds: ["label-design", "label-docs", "label-research", "label-backend", "label-frontend", "label-ops"], description: "Ship timeline" }]);
  });

  // CT-06, CT-07
  it("keeps every card in place when a timer starts and stops", async (t) => {
    const { page } = await inProgressFixture(t, 1280);
    const play = page.getByRole("button", { name: "Start a session for Ship timeline" });
    await play.waitFor();
    const column = await page.locator(".board-card").first().evaluate((element) => element.closest(".kanban-column").querySelector("h2").textContent.trim());
    assert.equal(column, "In Progress");
    const boxes = () => page.locator(".board-card, .kanban-column").evaluateAll((items) => items.map((item) => { const box = item.getBoundingClientRect(); return [box.x, box.y, box.width, box.height].map(Math.round).join(","); }));
    const before = await boxes();
    await activate(play);
    await page.getByRole("button", { name: "Stop timer" }).waitFor();
    await page.locator(".board-card-play").first().waitFor({ state: "hidden" });
    assert.deepEqual(await boxes(), before, "Starting a timer does not move or resize cards");
    assert.equal(await page.locator(".board-card").first().getByRole("button", { name: /Start a session for/ }).count(), 0, "The hidden play slot is not a button to assistive tech");
    await activate(page.getByRole("button", { name: "Stop timer" }));
    await play.waitFor();
    assert.deepEqual(await boxes(), before, "Stopping a timer does not move or resize cards");

    // Moving a path card out of In Progress takes its play button away.
    await activate(page.locator(".board-card").first());
    await page.getByRole("combobox", { name: "Status" }).selectOption({ label: "Backlog" });
    await closeCard(page);
    await page.locator(".kanban-column").first().locator(".board-card", { hasText: "Ship timeline" }).waitFor();
    assert.equal(await page.locator(".board-card-play").count(), 0);
  });

  // CT-07: the play slot keeps its space without pushing the labels down.
  it("keeps labels right under the priority on cards with a play button", async (t) => {
    const { page } = await inProgressFixture(t, 1280);
    const card = page.locator(".board-card").filter({ has: page.locator(".board-card-play") }).filter({ has: page.locator(".board-card-labels") }).first();
    await card.waitFor();
    const gap = async () => {
      const [priority, labels, play] = await Promise.all([card.locator(".priority").boundingBox(), card.locator(".board-card-labels").boundingBox(), card.locator(".board-card-play").boundingBox()]);
      return { gap: labels.y - (priority.y + priority.height), labels, play };
    };
    // Without a play button the top row is its min-height and the labels follow at their own margin.
    const expected = await card.evaluate((element) => {
      const [top, priority, labels] = [".board-card-top", ".priority", ".board-card-labels"].map((selector) => element.querySelector(selector));
      return parseFloat(getComputedStyle(top).minHeight) - priority.getBoundingClientRect().height + parseFloat(getComputedStyle(labels).marginTop);
    });
    const shown = await gap();
    assert.ok(Math.abs(shown.gap - expected) < 0.5, `Labels sit right under the priority (${shown.gap}px, expected ${expected}px)`);
    assert.ok(shown.labels.y >= shown.play.y + shown.play.height || shown.labels.x + shown.labels.width <= shown.play.x, "Labels never run under the play button");
    await activate(card.locator(".board-card-play"));
    await page.getByRole("button", { name: "Stop timer" }).waitFor();
    assert.deepEqual(await gap().then(({ gap }) => gap), shown.gap, "Hiding the play button keeps the labels in place");
  });

  it("darkens the play button in dark theme, on cards and in the tracker", async (t) => {
    const { page } = await inProgressFixture(t, 1280);
    await page.locator(".board-card-play").first().waitFor();
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    const luminance = (color) => { const [r, g, b] = color.match(/\d+/g).slice(0, 3).map(Number); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const cardBackground = await page.locator(".board-card .board-card-play").first().evaluate((element) => getComputedStyle(element).backgroundColor);
    const trackerBackground = await page.getByRole("button", { name: "Start timer" }).evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.ok(luminance(cardBackground) < 80, `The card play button is dark (${cardBackground})`);
    assert.equal(trackerBackground, cardBackground, "The tracker shares the dark play button");
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    assert.equal(await page.getByRole("button", { name: "Start timer" }).evaluate((element) => getComputedStyle(element).backgroundColor), "rgb(237, 248, 240)", "Light theme keeps the original play button");
  });

  for (const [width, height] of [[1280, 900], [390, 844]]) {
    it(`keeps columns equally tall, within the screen, and scrollable (${width}x${height})`, async (t) => {
      const { page } = await fixture(t, width, true);
      await page.setViewportSize({ width, height });
      await page.waitForFunction((size) => window.innerHeight === size.height && window.innerWidth === size.width, { width, height });
      await page.locator(".board-card").first().waitFor();
      const columns = page.locator(".kanban-column");
      const heights = await columns.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().height)));
      assert.ok(heights.every((value) => Math.abs(value - heights[0]) <= 1), `Columns share one height: ${heights}`);
      const bottom = await columns.first().evaluate((item) => item.getBoundingClientRect().bottom);
      assert.ok(bottom <= height, `Columns end within the screen (${bottom} <= ${height})`);
      const trackerTop = (await page.locator(".floating-tracker-host").boundingBox()).y;
      assert.ok(bottom <= trackerTop, `The floating tracker does not cover the columns (${bottom} <= ${trackerTop})`);
      const dense = columns.first();
      assert.ok(await dense.evaluate((item) => item.scrollHeight > item.clientHeight), "The dense column overflows inside itself");
      await dense.evaluate((item) => { item.scrollTop = 200; });
      assert.ok(await dense.evaluate((item) => item.scrollTop > 0), "The hidden cards scroll into view");
      assert.equal(await dense.locator("header").evaluate((header) => getComputedStyle(header).position), "sticky", "The column header stays visible while scrolling");

      // A keyboard or an address bar shrinks the visible viewport; the columns follow.
      await page.setViewportSize({ width, height: height - 250 });
      await page.waitForFunction((limit) => document.querySelector(".kanban-column").getBoundingClientRect().bottom <= limit, height - 250);
      const shortBottom = await columns.first().evaluate((item) => item.getBoundingClientRect().bottom);
      const shortTrackerTop = (await page.locator(".floating-tracker-host").boundingBox()).y;
      assert.ok(shortBottom <= shortTrackerTop, `The floating tracker stays clear after the viewport shrinks (${shortBottom} <= ${shortTrackerTop})`);
    });
  }

  it("keeps short columns equal to the tallest one", async (t) => {
    const { page } = await fixture(t, 1280);
    await page.locator(".board-card").first().waitFor();
    const heights = await page.locator(".kanban-column").evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().height)));
    assert.ok(heights.every((value) => value === heights[0]), `Columns share one height: ${heights}`);
  });

  // CD-04
  it("opens the card path menu under its field on desktop and phone", async (t) => {
    for (const width of [1280, 390, 320]) {
      const { page } = await fixture(t, width);
      await activate(page.locator(".board-card").first());
      const header = page.locator(".card-editor-header");
      const field = page.locator(".card-editor-header .card-path-picker .v-field");
      await activate(field);
      const menu = page.locator(".card-path-menu");
      await menu.locator(".v-list-item").first().waitFor();
      await page.waitForTimeout(50);
      const [fieldBox, menuBox] = [await field.boundingBox(), await menu.boundingBox()];
      assert.ok(menuBox.y >= fieldBox.y + fieldBox.height - 1 && menuBox.y <= fieldBox.y + fieldBox.height + 8, `${width}px: the menu opens right under the field (${menuBox.y} vs ${fieldBox.y + fieldBox.height})`);
      assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= width, `${width}px: the menu stays inside the viewport`);
      assert.ok(Math.abs(menuBox.x - fieldBox.x) <= 2 || Math.abs(menuBox.x + menuBox.width - fieldBox.x - fieldBox.width) <= 2, `${width}px: the menu lines up with an edge of the field`);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      assert.equal(await page.locator(".card-editor").count(), 1, "Escape closes the path menu before the editor");
      const order = await header.evaluate((element) => [...element.children].map((child) => child.classList.contains("card-path-picker") ? "path" : child.getAttribute("name") || child.getAttribute("aria-label") || child.className));
      assert.deepEqual(order.filter((item) => !/board-card-play|^Start a session/.test(item)), ["title", "path", "Close card"]);
      await pickCardPath(page, "No path");
      assert.equal(await cardPathText(page), "No path");
      await pickCardPath(page, "Research");
      assert.equal(await cardPathText(page), "Research");
      await closeCard(page);
    }
  });

  // CD-01, CD-03, CD-05
  it("keeps every card editor control in its own slot on desktop and phone", async (t) => {
    for (const width of [1280, 390, 320]) {
      const { page } = await fixture(t, width);
      await activate(page.locator(".board-card").first());
      const editor = page.locator(".card-editor");
      await page.waitForFunction(() => document.querySelectorAll(".card-editor .label-picker-control .selected-chip").length > 0);
      const chipNames = (await editor.locator(".label-picker-control .selected-chip .chip-name").allInnerTexts()).map((name) => name.trim());
      assert.ok(chipNames.length && chipNames.every((name) => name.length > 0), `${width}px: label chips show their names (${JSON.stringify(chipNames)})`);
      const saved = cardSaved(page);
      await activate(editor.locator(".ProseMirror"));
      await page.keyboard.type("Edited");
      await saved;
      await page.waitForTimeout(100);
      assert.doesNotMatch(await editor.innerText(), /Saving|Saved/, `${width}px: no autosave text`);
      for (const row of [".card-editor-header", ".card-editor-footer"]) {
        const boxes = await editor.locator(row).evaluate((element) => {
          const outer = element.getBoundingClientRect();
          return { outer: { left: outer.left, right: outer.right }, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, overflow: element.scrollWidth - element.clientWidth, children: [...element.children].filter((child) => child.getClientRects().length).map((child) => { const box = child.getBoundingClientRect(); return { name: child.getAttribute("aria-label") || child.getAttribute("name") || child.className.split(" ")[0], clientWidth: child.clientWidth, scrollWidth: child.scrollWidth, left: box.left, right: box.right, top: box.top, bottom: box.bottom }; }) };
        });
        assert.ok(boxes.overflow <= 0, `${width}px: ${row} does not overflow (${JSON.stringify(boxes)})`);
        for (const child of boxes.children) assert.ok(child.left >= boxes.outer.left - 1 && child.right <= boxes.outer.right + 1, `${width}px: ${child.name} stays inside ${row}`);
        for (let i = 0; i < boxes.children.length; i += 1) for (let j = i + 1; j < boxes.children.length; j += 1) {
          const [a, b] = [boxes.children[i], boxes.children[j]];
          const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
          assert.ok(!overlap, `${width}px: ${a.name} and ${b.name} do not overlap in ${row}`);
        }
      }
      const [labels, archive] = [await editor.locator(".card-labels-picker-wrap").boundingBox(), await editor.getByRole("button", { name: "Archive card" }).boundingBox()];
      if (width <= 390) {
        assert.ok(labels.y > archive.y + archive.height - 1, "On phones the label picker gets its own full-width row below the metadata controls");
        assert.ok(archive.width >= 44 && archive.height >= 44, "The phone archive action keeps a 44px touch target");
      } else assert.ok(Math.abs(labels.y + labels.height / 2 - (archive.y + archive.height / 2)) <= 4, `${width}px: the archive button stays on the labels' row`);
      if (width <= 390) {
        const initial = await editor.boundingBox();
        assert.ok(initial.y >= 0 && initial.y + initial.height <= 900, "The phone editor stays inside the visual viewport");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "The phone editor does not create page overflow");
      }
      if (width === 390) {
        await activate(editor.locator(".ProseMirror"));
        await page.setViewportSize({ width, height: 520 });
        await page.waitForFunction(() => {
          const dialog = document.querySelector(".card-editor");
          return dialog && Math.abs(dialog.getBoundingClientRect().height - (window.visualViewport?.height || window.innerHeight)) < 2;
        });
        const shortViewport = await editor.boundingBox();
        assert.ok(shortViewport.y >= 0 && shortViewport.y + shortViewport.height <= 520, "The editor resizes with a shortened phone viewport (software keyboard simulation)");
        await page.evaluate(() => {
          const viewport = window.visualViewport;
          if (!viewport) return;
          Object.defineProperty(viewport, "height", { configurable: true, get: () => 440 });
          Object.defineProperty(viewport, "offsetTop", { configurable: true, get: () => 80 });
          viewport.dispatchEvent(new Event("resize"));
        });
        await page.waitForFunction(() => {
          const dialog = document.querySelector(".card-editor");
          return dialog && Math.abs(dialog.getBoundingClientRect().top - 80) < 2 && dialog.getBoundingClientRect().bottom <= 520;
        });
        const shiftedViewport = await editor.boundingBox();
        assert.ok(shiftedViewport.y >= 80 && shiftedViewport.y + shiftedViewport.height <= 520, "The editor follows a vertically shifted visual viewport while the keyboard is open");
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => {
          const viewport = window.visualViewport;
          if (!viewport) return;
          delete viewport.height;
          delete viewport.offsetTop;
          viewport.dispatchEvent(new Event("resize"));
        });
        await page.waitForFunction(() => {
          const dialog = document.querySelector(".card-editor");
          const height = window.visualViewport?.height || window.innerHeight;
          return dialog && Math.abs(dialog.getBoundingClientRect().height - height) < 2 && Math.abs(height - 900) < 2;
        });
      }
      await page.screenshot({ path: join(screenshotDir, `card-editor-${width}.png`) });
      await closeCard(page);
    }
  });

  it("searches and picks card labels, then shows them on the card", async (t) => {
    const { page } = await fixture(t, 1280);
    await activate(page.locator(".board-card").first());
    const picker = page.locator(".card-labels-picker-wrap");
    await activate(picker.getByRole("button", { name: "Open label picker" }));
    const input = page.getByRole("combobox", { name: "Card labels" });
    await input.fill("bu");
    const options = page.locator(".label-picker-menu [role=option]");
    const bugOption = options.filter({ has: page.locator(".option-name", { hasText: "Bug" }) });
    await bugOption.waitFor();
    assert.equal(await bugOption.locator(".option-name").textContent(), "Bug", "Typing searches the labels");
    const saved = cardSaved(page);
    await activate(bugOption);
    // Bug is the seventh label, so it joins the count rather than a visible chip.
    const moreChip = picker.locator(".label-picker-control > .more-chip");
    await moreChip.waitFor();
    await page.waitForFunction(() => { const more = document.querySelector(".card-labels-picker-wrap .label-picker-control > .more-chip"); const chips = document.querySelectorAll(".card-labels-picker-wrap .label-picker-control > .selected-chip").length; return more && chips + Number(more.textContent.trim().slice(1)) === 7; });
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".card-editor").count(), 1, "Escape closes the label menu before the editor");
    await saved;
    await closeCard(page);
    await page.locator(".board-card .board-card-label", { hasText: "Bug" }).waitFor();
  });

  it("keeps the label picker to one row with a count and lists selected labels first", async (t) => {
    const { page } = await fixture(t, 1280);
    await activate(page.locator(".board-card").first());
    const picker = page.locator(".card-labels-picker-wrap");
    const moreChip = picker.locator(".label-picker-control > .more-chip");
    await moreChip.waitFor();
    await page.waitForFunction(() => document.querySelectorAll(".card-labels-picker-wrap .selected-chip").length > 0);
    const field = await picker.locator(".label-picker-control").boundingBox();
    assert.ok(field.height <= 44, `The picker stays within its compact field (${field.height}px)`);
    const chips = await picker.locator(".label-picker-control > .selected-chip").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
    assert.ok(chips.length >= 1 && chips.length < 6, `Only the chips that fit are shown (${chips.length})`);
    assert.ok(chips.every((top) => Math.abs(top - chips[0]) < 1), "Chips stay on one row");
    assert.equal((await moreChip.innerText()).trim(), `+${6 - chips.length}`);
    await activate(picker.getByRole("button", { name: "Open label picker" }));
    const options = (await page.locator(".label-picker-menu .option-name").allInnerTexts()).map((name) => name.trim());
    assert.deepEqual(options.slice(0, 6).sort(), ["Backend", "Design", "Docs", "Frontend", "Operations", "Research"], "Selected labels come first");
    assert.equal(options[6], "Bug");
  });

  it("turns off browser completions on the board's inputs", async (t) => {
    const { page } = await fixture(t, 1280);
    await activate(page.locator(".board-card").first());
    await activate(page.locator(".card-labels-picker-wrap").getByRole("button", { name: "Open label picker" }));
    const fields = await page.locator("input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea").evaluateAll((items) => items.map((item) => `${item.getAttribute("aria-label") || item.name || item.className}:${item.getAttribute("autocomplete")}`));
    assert.ok(fields.length >= 3, `Title, dates, and labels at least (${fields})`);
    assert.deepEqual(fields.filter((field) => !field.endsWith(":off")), [], "Every field opts out of browser completions");
  });

  it("keeps a card's labels to one compact row between priority and title", async (t) => {
    const { page } = await fixture(t, 1280);
    const card = page.locator(".board-card").first();
    const row = card.locator(".board-card-labels");
    await row.waitFor();
    const chips = await row.locator(".board-card-label").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
    assert.ok(chips.length > 1);
    assert.ok(chips.every((top) => Math.abs(top - chips[0]) < 1), "Every label sits on one row");
    const box = await row.boundingBox();
    assert.ok(box.height <= 24, `The label row is compact (${box.height}px)`);
    assert.ok(await row.evaluate((element) => element.scrollWidth >= element.clientWidth && getComputedStyle(element).overflow === "hidden"), "Extra labels are clipped, not wrapped");
    const priority = await card.locator(".priority").boundingBox();
    const title = await card.locator("h3").boundingBox();
    assert.ok(priority.y + priority.height <= box.y && box.y + box.height <= title.y, "Labels sit between the priority and the title");
  });

  it("moves the view switch and board settings into the board menu on phones", async (t) => {
    const { page } = await fixture(t, 390);
    await page.locator(".board-card").first().waitFor();
    assert.equal(await page.locator(".view-switch").isVisible().catch(() => false), false, "No view switch row on phones");
    assert.equal(await page.getByRole("button", { name: "Manage boards", exact: true }).count(), 0, "No gear on phones");
    const menuButton = page.getByRole("button", { name: "Board menu" });
    await menuButton.tap();
    const menu = page.getByRole("menu", { name: "Board menu" });
    assert.deepEqual(await menu.locator('[role^="menuitem"]').evaluateAll((items) => items.map((item) => `${item.getAttribute("role")}:${item.textContent.trim()}:${item.getAttribute("aria-checked") ?? ""}`)), ["menuitemradio:Kanban:true", "menuitemradio:Gantt:false", "menuitem:Manage boards…:"]);
    await menu.getByRole("menuitemradio", { name: "Gantt" }).tap();
    await menu.waitFor({ state: "detached" });
    await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "gantt");
    const ganttBoardButton = page.getByRole("button", { name: /^Choose board:/ });
    await ganttBoardButton.tap();
    const ganttMenu = page.getByRole("menu", { name: "Choose board" });
    assert.equal(await ganttMenu.getByRole("menuitemradio", { name: "Gantt" }).getAttribute("aria-checked"), "true");
    await ganttMenu.getByRole("menuitem", { name: "Manage boards…" }).tap();
    const manager = page.getByRole("dialog", { name: "Boards" });
    await manager.waitFor();
    assert.equal(await manager.evaluate((dialog) => dialog.contains(document.activeElement)), true, "Opening the dialog moves focus inside it");
    await manager.getByRole("button", { name: "Done" }).tap();
    await manager.waitFor({ state: "detached" });
  });

  it("keeps the view switch and gear in the toolbar on wide screens", async (t) => {
    const { page } = await fixture(t, 1280);
    await page.locator(".board-card").first().waitFor();
    assert.equal(await page.locator(".view-switch").isVisible(), true);
    assert.equal(await page.getByRole("button", { name: "Manage boards", exact: true }).isVisible(), true);
    assert.equal(await page.locator("button.board-tab-more").count(), 0, "No menu when every board fits");
  });

  it("reports a failed action in a snackbar above the floating tracker", async (t) => {
    const { page, context } = await inProgressFixture(t, 390);
    await context.route("**/api/v1/timers", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.fallback()));
    await activate(page.locator(".board-card-play").first());
    const snackbar = page.locator(".app-snackbar").filter({ hasText: "Could not start a session. Try again." });
    await snackbar.waitFor();
    assert.equal(await page.locator(".board-error").count(), 0, "Action errors do not use the inline banner");
    assert.equal(await snackbar.getByRole("status").count(), 1, "The snackbar is announced politely");
    const box = await snackbar.locator(".v-snackbar__wrapper").boundingBox();
    const tracker = await page.locator(".floating-tracker").boundingBox();
    assert.ok(box.y + box.height <= tracker.y - 4, `The snackbar sits above the tracker (${box.y + box.height} <= ${tracker.y})`);
    assert.ok(box.x >= 0 && box.x + box.width <= 390, "The snackbar fits the phone screen");
    await activate(snackbar.getByRole("button", { name: "Dismiss message" }));
    await snackbar.waitFor({ state: "detached" });
  });

  // CS-04, AB-13
  it("cycles a column's sort from its header", async (t) => {
    const { page, sortRequests, firstPageRequests } = await fixture(t, 1280);
    await page.locator(".board-card").first().waitFor();
    const reloadsBefore = firstPageRequests.filter((id) => id === "status-0").length;
    await activate(page.getByRole("button", { name: "Sort Backlog: unsorted" }));
    await page.getByRole("button", { name: "Sort Backlog: priority first" }).waitFor();
    await activate(page.getByRole("button", { name: "Sort Backlog: priority first" }));
    await page.getByRole("button", { name: "Sort Backlog: priority last" }).waitFor();
    assert.deepEqual(sortRequests, ["status-0:PRIORITY", "status-0:PRIORITY_LAST"]);
    // The header label updates before the column's first page is re-requested.
    const reloads = () => firstPageRequests.filter((id) => id === "status-0").length;
    for (const deadline = Date.now() + 5000; reloads() < reloadsBefore + 2 && Date.now() < deadline;) await page.waitForTimeout(50);
    assert.equal(reloads(), reloadsBefore + 2, "Sorting reloads the column from its first page");
    await page.locator(".board-card").first().waitFor();
  });

  // CH-02, CH-03
  it("rings the card just closed and fades the ring out", async (t) => {
    const { page } = await fixture(t, 1280);
    await page.clock.install();
    const card = page.locator(".board-card").first();
    const ring = () => card.evaluate((element) => { const style = getComputedStyle(element, "::after"); return { content: style.content, name: style.animationName, duration: style.animationDuration, property: style.transitionProperty, opacity: Number(style.opacity), events: style.pointerEvents, marked: element.classList.contains("just-closed") }; });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const before = await card.boundingBox();
    await activate(card);
    await closeCard(page);
    let now = await ring();
    assert.ok(now.marked && now.content !== "none", "The closed card is ringed");
    assert.match(now.name, /^card-return-fade/, "Scoped keyframes carry a suffix");
    assert.equal(now.duration, "3s");
    assert.equal(now.events, "none");
    assert.deepEqual(await card.boundingBox(), before, "The ring does not move or resize the card");
    await page.evaluate(() => {
      const fade = document.getAnimations().find((animation) => animation.animationName?.startsWith("card-return-fade"));
      if (!fade) throw new Error("The highlight fade animation is not running");
      fade.currentTime = 1500;
    });
    now = await ring();
    assert.ok(now.opacity > 0 && now.opacity < 1, `The ring is fading (${now.opacity})`);
    await page.clock.fastForward(3000);
    assert.equal((await ring()).marked, false, "The ring is gone after 3 seconds");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await activate(card);
    await closeCard(page);
    now = await ring();
    assert.ok(now.marked);
    assert.equal(now.name, "none", "Reduced motion shows the ring without animating");
    assert.equal(now.opacity, 1);
    await page.clock.fastForward(3200);
    assert.equal((await ring()).marked, false);
  });

  it("restores focus to the card after closing its editor", async (t) => {
    const { page } = await fixture(t);
    const card = page.locator(".board-card").first();
    await activate(card);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".card-editor", { state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("board-card")), true);
  });

  it("warns before unloading a card with unsaved changes", async (t) => {
    const { page } = await fixture(t);
    await activate(page.locator(".board-card").first());
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Unsaved navigation");
    const unloadResult = await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return { defaultPrevented: event.defaultPrevented, returnValue: event.returnValue };
    });
    assert.equal(unloadResult.defaultPrevented || unloadResult.returnValue === "", true);
  });

  it("keeps a conflicted card editor open and allows a retry", async (t) => {
    const { page } = await fixture(t, 390, false, false, false, false, true);
    await activate(page.locator(".board-card").first());
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Retry this save");
    await page.getByRole("alert").filter({ hasText: "changed elsewhere" }).waitFor();
    assert.equal(await page.getByRole("textbox", { name: "Title", exact: true }).inputValue(), "Retry this save", "The draft is kept");
    await activate(page.getByRole("button", { name: "Retry", exact: true }));
    await page.getByRole("heading", { name: "Retry this save" }).waitFor();
  });

  it("keeps a failed card save retryable without losing the draft", async (t) => {
    const { page } = await fixture(t, 390, false, false, false, false, true, 503);
    await activate(page.locator(".board-card").first());
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Retry after outage");
    await page.getByRole("alert").filter({ hasText: "Could not save card" }).waitFor();
    assert.equal(await page.getByRole("textbox", { name: "Title", exact: true }).inputValue(), "Retry after outage");
    await activate(page.getByRole("button", { name: "Retry", exact: true }));
    await page.getByRole("heading", { name: "Retry after outage" }).waitFor();
  });

  it("shows timeout-specific editor feedback and keeps the draft retryable", async (t) => {
    const { page } = await fixture(t, 390, false, false, false, false, false, 409, false, 16000);
    // The API client aborts after 15 seconds; a fake clock skips that wait
    // instead of sitting through it.
    await page.clock.install();
    await activate(page.locator(".board-card").first());
    const save = page.waitForRequest((request) => request.method() === "PUT" && request.url().includes("/cards/"));
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Timed out draft");
    await save;
    await page.clock.fastForward(15_000);
    await page.getByRole("alert").filter({ hasText: "The request timed out." }).waitFor({ timeout: 5000 });
    assert.equal(await page.getByRole("textbox", { name: "Title", exact: true }).inputValue(), "Timed out draft");
  });

  it("archives a card and restores it from the archive page", async (t) => {
    const { page } = await fixture(t);
    // evaluateAll does not wait, so let the card render first.
    await page.locator(".board-card", { hasText: "Ship timeline" }).waitFor();
    assert.equal(await page.locator(".board-card-play").count(), 0, "Cards outside In Progress carry no timer actions");
    await activate(page.locator(".board-card", { hasText: "Ship timeline" }));
    await activate(page.getByRole("button", { name: "Archive card" }));
    await page.getByRole("alertdialog", { name: "Archive card?" }).waitFor();
    await activate(page.getByRole("alertdialog").getByRole("button", { name: "Archive" }));
    await page.getByRole("heading", { name: "Ship timeline" }).waitFor({ state: "detached" });

    await openArchive(page);
    const restore = page.getByRole("button", { name: "Restore Ship timeline" });
    await restore.waitFor();
    // Only the archived card is listed; active cards stay on the board.
    assert.deepEqual(await page.locator(".archive-row strong").allInnerTexts(), ["Ship timeline"]);
    await activate(restore);
    await activate(page.getByRole("link", { name: "Back to board" }));
    await page.getByRole("heading", { name: "Ship timeline" }).waitFor();
  });

  it("renames a status in board settings and moves a card with the keyboard", async (t) => {
    const { page } = await fixture(t);
    const column = page.locator(".kanban-column").first();
    await column.getByRole("heading", { name: "Ship timeline" }).waitFor();
    assert.deepEqual(await column.locator("header button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))), ["Sort Backlog: unsorted", "Add card to Backlog"], "Columns only offer sorting and adding a card");
    const settings = await openBoardSettings(page);
    await settings.getByRole("textbox", { name: "Status name Backlog" }).fill("Ready");
    await settings.getByRole("textbox", { name: "Status name Backlog" }).press("Enter");
    await column.getByRole("heading", { name: "Ready" }).waitFor();
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached" });
    await setCardStatus(page, "Ship timeline", "Pending");
    await page.locator(".kanban-column").nth(1).getByRole("heading", { name: "Ship timeline" }).waitFor();
  });

  it("confirms status archival before sending the destructive request", async (t) => {
    const { page } = await fixture(t);
    const settings = await openBoardSettings(page);
    const trigger = settings.getByRole("button", { name: "Archive Backlog status" });
    await activate(trigger);
    const dialog = page.getByRole("alertdialog", { name: "Archive status?" });
    await dialog.waitFor();
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    const archive = dialog.getByRole("button", { name: "Archive" });
    assert.equal(await dialog.getAttribute("aria-modal"), "true");
    await page.waitForFunction((element) => element === document.activeElement, await cancel.elementHandle());
    await cancel.press("Shift+Tab");
    assert.equal(await archive.evaluate((element) => element === document.activeElement), true, "Shift+Tab wraps to Archive");
    await archive.press("Tab");
    assert.equal(await cancel.evaluate((element) => element === document.activeElement), true, "Tab wraps back to Cancel");
    await activate(dialog.getByRole("button", { name: "Cancel" }));
    assert.equal(await page.getByRole("alertdialog", { name: "Archive status?" }).count(), 0);
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true, "Cancel restores focus to the archive-status action");
    await activate(trigger);
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("alertdialog", { name: "Archive status?" }).count(), 0, "Escape cancels the confirmation");
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true, "Escape restores focus to the archive-status action");
  });

  it("explains why the last active status is disabled in board settings", async (t) => {
    const { page } = await fixture(t);
    await page.route("**/api/v1/boards/board-1/statuses", (route) => route.fulfill({ json: [statuses[0]] }));
    await page.reload();
    const settings = await openBoardSettings(page);
    const archive = settings.getByRole("button", { name: "Archive Backlog status" });

    await settings.getByText("Boards must keep one active status.").waitFor();
    assert.equal(await archive.isDisabled(), true);
    assert.equal(await archive.getAttribute("aria-describedby"), "last-active-status-help");
  });

  it("explains when another client makes a status the last active one", async (t) => {
    const { page } = await fixture(t);
    await page.route("**/api/v1/boards/board-1/statuses/status-0/archive", (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ message: "A board must keep one active status." }) }));

    const settings = await openBoardSettings(page);
    await activate(settings.getByRole("button", { name: "Archive Backlog status" }));
    await activate(page.getByRole("alertdialog", { name: "Archive status?" }).getByRole("button", { name: "Archive" }));

    await page.getByRole("alert").filter({ hasText: "A board must keep one active status." }).waitFor();
    assert.equal(await settings.getByRole("textbox", { name: "Status name Backlog" }).count(), 1);
    assert.equal(await settings.getByRole("button", { name: "Archive Backlog status" }).count(), 1);
  });

  it("reassigns cards when a status is archived", async (t) => {
    const { page } = await fixture(t);
    const settings = await openBoardSettings(page);
    await activate(settings.getByRole("button", { name: "Archive Backlog status" }));
    await activate(page.getByRole("alertdialog", { name: "Archive status?" }).getByRole("button", { name: "Archive" }));
    await settings.getByRole("textbox", { name: "Status name Backlog" }).waitFor({ state: "detached" });
    await activate(settings.getByRole("button", { name: "Done", exact: true }));
    await page.locator(".kanban-column").nth(0).getByRole("heading", { name: "Pending" }).waitFor();
    await page.locator(".kanban-column").nth(0).getByRole("heading", { name: "Ship timeline" }).waitFor();
    // The archived status is listed on the archive page, not inline on the board.
    assert.equal(await page.locator(".archived-list").count(), 0);
    await openArchive(page);
    await page.getByRole("button", { name: "Restore Backlog status" }).waitFor();
  });

  it("reorders statuses by dragging their handle in board settings", async (t) => {
    const { page } = await fixture(t, 1440);
    const settings = await openBoardSettings(page);
    assert.equal(await settings.getByRole("button", { name: /^Move / }).count(), 0, "Arrows are replaced by drag handles");
    const handle = await settings.getByRole("button", { name: "Reorder Pending" }).boundingBox();
    const target = await settings.getByRole("button", { name: "Reorder Backlog" }).boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + 4, { steps: 8 });
    await page.mouse.up();
    await activate(settings.getByRole("button", { name: "Done", exact: true }));
    await page.locator(".kanban-column").first().locator("h2").filter({ hasText: "Pending" }).waitFor();
    assert.equal(await page.locator(".kanban-column").nth(0).locator("h2").innerText(), "Pending");
    assert.equal(await page.locator(".kanban-column").nth(1).locator("h2").innerText(), "Backlog");
  });

  it("reorders statuses with the keyboard and persists their order after reload", async (t) => {
    const { page } = await fixture(t, 1440);
    const settings = await openBoardSettings(page);
    const pending = settings.getByRole("button", { name: "Reorder Pending" });
    await pending.focus();
    await page.keyboard.press("ArrowUp");
    await page.waitForFunction(() => {
      const names = [...document.querySelectorAll(".settings-statuses input")].map((input) => input.getAttribute("aria-label")?.replace("Status name ", ""));
      return names.join(",") === "Pending,Backlog,In Progress,Done";
    });
    await activate(settings.getByRole("button", { name: "Done", exact: true }));
    await page.waitForFunction(() => [...document.querySelectorAll(".kanban-column h2")].map((heading) => heading.textContent?.trim()).join(",") === "Pending,Backlog,In Progress,Done");

    await page.reload();
    await page.locator(".board-page").waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll(".kanban-column h2")].map((heading) => heading.textContent?.trim()).join(",") === "Pending,Backlog,In Progress,Done");
  });

  it("reorders statuses with touch-sized actions at phone width", async (t) => {
    const { page } = await fixture(t, 390);
    const settings = await openBoardSettings(page);
    const moveUp = settings.getByRole("button", { name: "Move Pending up" });
    const bounds = await moveUp.boundingBox();
    assert.ok(bounds && bounds.width >= 44 && bounds.height >= 44, JSON.stringify(bounds));
    await moveUp.tap();
    await page.waitForFunction(() => [...document.querySelectorAll(".settings-statuses input")].map((input) => input.getAttribute("aria-label")?.replace("Status name ", "")).join(",") === "Pending,Backlog,In Progress,Done");
    await settings.getByRole("button", { name: "Done", exact: true }).tap();
    await page.reload();
    await page.locator(".board-page").waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll(".kanban-column h2")].map((heading) => heading.textContent?.trim()).join(",") === "Pending,Backlog,In Progress,Done");
  });

  it("moves an existing card with pointer drag and drop", async (t) => {
    const { page } = await fixture(t);
    await page.locator(".board-card").first().evaluate((card, target) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("text/plain", card.getAttribute("data-card-id") || "card-1");
      card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }));
    }, await page.locator(".kanban-column").nth(1).elementHandle());
    await page.locator(".kanban-column").nth(1).getByRole("heading", { name: "Ship timeline" }).waitFor();
  });

  it("rolls back a failed pointer card reorder and reports how to recover", async (t) => {
    const { page, getCardMoveRequests } = await fixture(t, 390, true, false, false, false, false, 409, false, 0, "status-0", null, true);
    const column = page.locator(".kanban-column").first();
    const first = column.locator(".board-card").nth(0);
    const second = column.locator(".board-card").nth(1);
    await first.evaluate((card, target) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("text/plain", card.getAttribute("data-card-id") || "dense-0");
      card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }));
    }, await second.elementHandle());
    await page.getByRole("status").filter({ hasText: "Could not reorder card. The change was rolled back." }).waitFor();
    assert.equal(await column.locator(".board-card h3").first().innerText(), "Dense card 1");
    assert.equal(await column.locator(".board-card h3").nth(1).innerText(), "Dense card 2");
    assert.equal(getCardMoveRequests(), 1);
  });

  it("inserts a dragged card at the pointer target within its column", async (t) => {
    const { page } = await fixture(t, 390, true);
    const column = page.locator(".kanban-column").first();
    const first = column.locator(".board-card").nth(0);
    const second = column.locator(".board-card").nth(1);
    await first.evaluate((card, target) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("text/plain", "dense-0");
      card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }));
    }, await second.elementHandle());
    await page.waitForFunction(() => document.querySelector(".kanban-column")?.querySelector(".board-card h3")?.textContent === "Dense card 2");
    assert.equal(await column.locator(".board-card h3").first().innerText(), "Dense card 2");
    assert.equal(await column.locator(".board-card h3").nth(1).innerText(), "Dense card 1");
  });

  it("moves a card with touch taps through the editor's status select", async (t) => {
    const { page } = await fixture(t, 390);
    await page.locator(".board-card", { hasText: "Ship timeline" }).tap();
    const title = page.getByRole("textbox", { name: "Title" });
    assert.equal(await title.inputValue(), "Ship timeline");
    assert.equal(new URL(page.url()).searchParams.get("card"), "card-1");
    const saved = cardSaved(page);
    await title.fill("Touch edited card");
    await saved;
    const status = page.getByRole("combobox", { name: "Status" });
    const pending = await status.locator("option").evaluateAll((options) => options.find((option) => option.textContent.trim() === "Pending")?.value);
    await chooseNativeOption(status, pending);
    await page.getByRole("button", { name: "Close card" }).tap();
    await page.locator(".kanban-column").nth(1).getByRole("heading", { name: "Touch edited card" }).waitFor();
  });

  it("reorders cards in a column with the keyboard alternative", async (t) => {
    const { page, getCardMoveRequests } = await fixture(t, 390, true);
    const column = page.locator(".kanban-column").first();
    const first = column.locator(".board-card").first();
    await first.focus();
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction(() => document.querySelector(".kanban-column")?.querySelector(".board-card h3")?.textContent === "Dense card 2");
    assert.equal(await column.locator(".board-card h3").first().innerText(), "Dense card 2");
    assert.equal(getCardMoveRequests(), 1, "Keyboard reorder persists through the move endpoint");
    await page.reload();
    await page.locator(".board-card").first().waitFor();
    assert.deepEqual(
      await page.locator(".kanban-column").first().locator(".board-card h3").allInnerTexts().then((titles) => titles.slice(0, 2)),
      ["Dense card 2", "Dense card 1"],
      "The reordered cards retain their positions after reload",
    );
  });

  it("reorders cards with touch-sized actions at phone width", async (t) => {
    const { page, getCardMoveRequests } = await fixture(t, 390, true);
    const column = page.locator(".kanban-column").first();
    const moveUp = page.getByRole("button", { name: "Move Dense card 2 up" });
    const bounds = await moveUp.boundingBox();
    assert.ok(bounds && bounds.width >= 44 && bounds.height >= 44, JSON.stringify(bounds));
    await moveUp.tap();
    await page.waitForFunction(() => document.querySelector(".kanban-column")?.querySelector(".board-card h3")?.textContent === "Dense card 2");
    assert.equal(getCardMoveRequests(), 1, "Touch reorder persists through the move endpoint");
    await page.reload();
    await page.locator(".board-card").first().waitFor();
    assert.deepEqual(await column.locator(".board-card h3").allInnerTexts().then((titles) => titles.slice(0, 2)), ["Dense card 2", "Dense card 1"]);
  });

  it("restores an archived status from the archive page", async (t) => {
    const { page } = await fixture(t, 390, false, false, true);
    await page.locator(".kanban-column").first().waitFor();
    assert.equal(await page.locator(".kanban-column").count(), 3, "The archived status is hidden from the board");
    await openArchive(page);
    await activate(page.getByRole("button", { name: "Restore Done status" }));
    await page.getByRole("button", { name: "Restore Done status" }).waitFor({ state: "detached" });
    await activate(page.getByRole("link", { name: "Back to board" }));
    await page.locator(".kanban-column").filter({ has: page.locator("h2", { hasText: "Done" }) }).waitFor();
  });

  it("loads a dense column in a 20-card page and exposes the next page", async (t) => {
    const { page } = await fixture(t, 800, true);
    await page.getByRole("heading", { name: "Dense card 1", exact: true }).waitFor();
    assert.equal(await page.locator(".kanban-column").first().locator(".board-card").count(), 20);
    assert.equal(await page.getByRole("button", { name: /Load more cards/ }).count(), 0);
    await page.locator(".load-more-sentinel").first().evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.getByRole("heading", { name: "Dense card 21" }).waitFor();
    assert.equal(await page.locator(".kanban-column").first().locator(".board-card").count(), 21);
  });

  it("keeps dense position order and ignores an invalid drop", async (t) => {
    const { page, getCardMoveRequests } = await fixture(t, 800, true);
    const cardsInColumn = page.locator(".kanban-column").first().locator(".board-card");
    await page.getByRole("heading", { name: "Dense card 20", exact: true }).waitFor();
    assert.deepEqual((await cardsInColumn.locator("h3").allTextContents()).slice(0, 20), Array.from({ length: 20 }, (_, index) => `Dense card ${index + 1}`));
    await page.locator(".kanban-column").nth(1).evaluate((element) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("text/plain", "missing-card");
      element.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }));
    });
    assert.equal(getCardMoveRequests(), 0);
    assert.equal(await cardsInColumn.count(), 20);
  });

  it("keeps page order stable when priority-sorted cards have ties", async (t) => {
    const { page } = await fixture(t, 800, true);
    const column = page.locator(".kanban-column").first();
    await page.getByRole("heading", { name: "Dense card 20", exact: true }).waitFor();
    await activate(column.getByRole("button", { name: "Sort Backlog: unsorted" }));
    await column.getByRole("button", { name: "Sort Backlog: priority first" }).waitFor();
    await column.locator(".load-more-sentinel").evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.getByRole("heading", { name: "Dense card 21", exact: true }).waitFor();

    assert.deepEqual(await column.locator(".board-card h3").allTextContents(), Array.from({ length: 21 }, (_, index) => `Dense card ${index + 1}`));
  });

  it("retries a failed lazy page without losing the existing cards", async (t) => {
    const { page } = await fixture(t, 800, true, false, false, false, false, 409, true);
    await page.getByRole("heading", { name: "Dense card 20", exact: true }).waitFor();
    await page.locator(".load-more-sentinel").first().evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.getByRole("button", { name: "Retry loading cards" }).waitFor();
    assert.equal(await page.locator(".kanban-column").first().locator(".board-card").count(), 20);
    await activate(page.getByRole("button", { name: "Retry loading cards" }));
    await page.getByRole("heading", { name: "Dense card 21", exact: true }).waitFor();
  });

  it("coalesces duplicate lazy-page boundary requests in the browser", async (t) => {
    const { page, getLazyPageRequests } = await fixture(t, 800, true);
    const sentinel = page.locator(".load-more-sentinel").first();
    await sentinel.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await sentinel.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.getByRole("heading", { name: "Dense card 21", exact: true }).waitFor();
    assert.equal(getLazyPageRequests(), 1);
  });

  it("lets the user dismiss a recoverable board-load error", async (t) => {
    const { page } = await fixture(t, 390, false, true);
    await page.getByRole("alert").waitFor();
    await activate(page.getByRole("button", { name: "Dismiss board error" }));
    assert.equal(await page.getByRole("alert").count(), 0);
  });

  it("confirms board archival before sending the destructive request", async (t) => {
    const { page, getBoardArchiveRequests } = await fixture(t);
    assert.equal(await page.locator("footer.board-footer").getByRole("button").count(), 0, "Board archival is not a page-level control");
    const settings = await openBoardSettings(page);
    await activate(settings.getByRole("button", { name: "Archive board" }));
    await page.getByRole("alertdialog", { name: "Archive board?" }).waitFor();
    assert.equal(getBoardArchiveRequests(), 0);
    await activate(page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }));
    assert.equal(await page.getByRole("alertdialog").count(), 0);
    assert.equal(getBoardArchiveRequests(), 0);
    await activate(settings.getByRole("button", { name: "Archive board" }));
    await activate(page.getByRole("alertdialog").getByRole("button", { name: "Archive" }));
    await settings.waitFor({ state: "detached" });
    await page.getByRole("heading", { name: "Create your first board" }).waitFor();
    assert.equal(await page.locator(".board-card").count(), 0);
    assert.equal(getBoardArchiveRequests(), 1);
  });
});

// PB-28: every path owns a board; hiding it from the Paths page removes its tab.
describe("path boards", { concurrency: 4 }, () => {
  async function pathBoardFixture(t, width = 1280, height = 900, boardCount = 2) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width <= 390, colorScheme: "light", reducedMotion: "reduce" });
    t.after(() => context.close());
    if (width <= 390) await requireTouchInput(t, context);
    const paths = [];
    const boards = Array.from({ length: boardCount }, (_, index) => ({ id: `custom-${index + 1}`, name: index === 0 ? "Custom" : index === 1 ? "Second" : `Board ${index + 1}`, archived: false, pathId: null, hidden: false, pinned: false }));
    const boardStatuses = {};
    const boardCards = {};
    const visibilityRequests = [];
    const orderRequests = [];
    const statusesFor = (boardId) => (boardStatuses[boardId] ||= ["Backlog", "Pending", "In Progress", "Done"].map((name, index) => ({ id: `${boardId}-status-${index}`, name, position: index, archived: false })));
    await context.addInitScript(() => localStorage.setItem("know_token", "board-test-token"));
    await context.route("**/api/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname.replace("/api/v1", "");
      const method = request.method();
      let body = [];
      let status = 200;
      let match;
      if (path === "/paths" && method === "POST") {
        const input = request.postDataJSON();
        const id = `path-${paths.length + 1}`;
        const board = { id: `board-${id}`, name: input.name, archived: false, pathId: id, hidden: false, pinned: false };
        boards.splice(0, 0, board);
        body = { id, name: input.name, description: input.description || null, color: input.color || "#12ab78", status: "ACTIVE", boardId: board.id, boardHidden: false };
        paths.push(body);
        status = 201;
      } else if (path === "/paths") body = paths.map((item) => ({ ...item, boardHidden: boards.find((board) => board.id === item.boardId).hidden }));
      else if (path === "/boards") body = url.searchParams.get("archived") === "true" ? [] : boards.filter((board) => url.searchParams.get("includeHidden") === "true" || !board.hidden);
      else if ((match = path.match(/^\/boards\/([^/]+)\/pin$/))) {
        const board = boards.find((item) => item.id === match[1]);
        board.pinned = request.postDataJSON().pinned;
        boards.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
        body = board;
      } else if (path === "/boards/order" && method === "PUT") {
        const ids = request.postDataJSON().ids;
        orderRequests.push(ids);
        const ordered = ids.map((id) => boards.find((item) => item.id === id));
        for (let index = 0, next = 0; index < boards.length; index += 1) if (ids.includes(boards[index].id)) boards[index] = ordered[next++];
        status = 204;
        body = "";
      } else if ((match = path.match(/^\/boards\/([^/]+)\/visibility$/))) {
        const board = boards.find((item) => item.id === match[1]);
        board.hidden = request.postDataJSON().hidden;
        visibilityRequests.push(request.postDataJSON());
        body = board;
      } else if ((match = path.match(/^\/boards\/([^/]+)\/statuses$/))) body = statusesFor(match[1]);
      else if ((match = path.match(/^\/boards\/([^/]+)\/cards\/page$/))) body = { items: (boardCards[match[1]] || []).filter((card) => card.statusId === url.searchParams.get("statusId")), nextCursor: null };
      else if ((match = path.match(/^\/boards\/([^/]+)\/cards$/)) && method === "POST") {
        const board = boards.find((item) => item.id === match[1]);
        const input = request.postDataJSON();
        const cards = (boardCards[board.id] ||= []);
        body = { id: `card-${board.id}-${cards.length + 1}`, statusId: input.statusId || statusesFor(board.id)[0].id, title: input.title || "", body: "{}", priority: "MEDIUM", position: cards.length, archived: false, pathIds: board.pathId ? [board.pathId] : [], labelIds: [], createdAt: "", updatedAt: "t1" };
        cards.push(body);
        status = 201;
      } else if ((match = path.match(/^\/boards\/([^/]+)\/cards\/([^/]+)$/)) && method === "PUT") {
        const card = boardCards[match[1]].find((item) => item.id === match[2]);
        Object.assign(card, request.postDataJSON(), { pathIds: card.pathIds });
        body = card;
      }
      await route.fulfill({ status, contentType: "application/json", body: status === 204 ? "" : JSON.stringify(body) });
    });
    const page = await context.newPage();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    return { page, origin, visibilityRequests, orderRequests };
  }

  it("creates a board with each path and hides it from the Paths page after confirmation", async (t) => {
    const { page, origin, visibilityRequests } = await pathBoardFixture(t);
    await page.goto(`${origin}/paths`);
    await activate(page.getByRole("button", { name: "Add path" }).first());
    await page.getByRole("textbox", { name: "New path name" }).fill("Launch");
    await activate(page.locator(".path-create-form").getByRole("button", { name: "Add path" }));
    await page.getByRole("heading", { name: "Launch" }).waitFor();

    await page.goto(`${origin}/board`);
    await page.getByRole("heading", { name: "Boards" }).waitFor();
    const launchTab = page.locator(".board-tab", { hasText: "Launch" });
    await launchTab.waitFor();
    assert.equal(await page.locator(".board-tab-dot").count(), 1);

    await activate(launchTab);
    await activate(page.getByRole("button", { name: "Add card to Backlog" }));
    await page.locator(".card-editor").waitFor();
    assert.equal(await page.locator(".card-editor .card-path-picker").count(), 0);
    await activate(page.getByRole("button", { name: "Close card" }));
    await page.locator(".card-editor").waitFor({ state: "detached" });

    await page.goto(`${origin}/paths`);
    await activate(page.getByRole("button", { name: "Edit" }).first());
    const toggle = page.getByRole("switch", { name: "Show on board" });
    assert.equal(await toggle.isChecked(), true);
    await activate(toggle);
    const dialog = page.locator(".prompt-dialog");
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /Hide the “Launch” board\?/);
    await activate(dialog.getByRole("button", { name: "Cancel" }));
    assert.equal(await toggle.isChecked(), true);
    assert.equal(visibilityRequests.length, 0);

    await activate(toggle);
    await activate(page.locator(".prompt-dialog").getByRole("button", { name: "Hide board" }));
    await page.getByText("Launch board is hidden").waitFor();
    assert.deepEqual(visibilityRequests, [{ hidden: true }]);

    await page.goto(`${origin}/board`);
    await page.locator(".board-tab", { hasText: "Custom" }).waitFor();
    assert.equal(await page.locator(".board-tab", { hasText: "Launch" }).count(), 0);
  });

  // PB-23, PB-24, PB-31: one gear opens the Boards dialog for pinning, ordering, and settings.
  it("pins and reorders boards from the Boards dialog and keeps them after reload", async (t) => {
    const { page, origin, orderRequests } = await pathBoardFixture(t);
    await page.goto(`${origin}/board`);
    await page.locator(".board-tab", { hasText: "Second" }).waitFor();
    assert.equal(await page.locator(".board-tab-settings").count(), 0);

    await boardAction(page, "Manage boards");
    const manager = page.getByRole("dialog", { name: "Boards" });
    const keyboardOrder = page.waitForResponse((response) => {
      const request = response.request();
      return new URL(response.url()).pathname.endsWith("/boards/order") &&
        request.method() === "PUT" &&
        JSON.stringify(request.postDataJSON().ids) === JSON.stringify(["custom-2", "custom-1"]);
    });
    await manager.getByRole("button", { name: "Reorder Second" }).press("ArrowUp");
    assert.equal((await keyboardOrder).status(), 204);
    await page.waitForFunction(() => document.querySelector(".boards-manager-name")?.textContent?.trim() === "Second");
    assert.deepEqual(orderRequests.at(-1), ["custom-2", "custom-1"]);

    const handle = manager.getByRole("button", { name: "Reorder Custom" });
    const target = manager.getByRole("button", { name: "Reorder Second" });
    const from = await handle.boundingBox();
    const to = await target.boundingBox();
    const pointerOrder = page.waitForResponse((response) => {
      const request = response.request();
      return new URL(response.url()).pathname.endsWith("/boards/order") &&
        request.method() === "PUT" &&
        JSON.stringify(request.postDataJSON().ids) === JSON.stringify(["custom-1", "custom-2"]);
    });
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y - 4, { steps: 6 });
    await page.mouse.up();
    assert.equal((await pointerOrder).status(), 204);
    await page.waitForFunction(() => document.querySelector(".boards-manager-name")?.textContent?.trim() === "Custom");
    assert.deepEqual(orderRequests.at(-1), ["custom-1", "custom-2"]);

    await activate(manager.getByRole("button", { name: "Pin Second" }));
    await manager.getByRole("button", { name: "Unpin Second" }).waitFor();
    assert.equal((await manager.locator(".boards-manager-name").first().innerText()).trim(), "Second");

    await activate(manager.getByRole("button", { name: "Custom", exact: true }));
    const settings = page.getByRole("dialog", { name: "Board settings" });
    await settings.waitFor();
    assert.equal(await settings.getByRole("textbox", { name: "Name", exact: true }).inputValue(), "Custom");

    await activate(settings.getByRole("button", { name: "Back to boards" }));
    await manager.waitFor();
    assert.equal(await settings.count(), 0);

    await page.reload();
    await page.locator(".board-page").waitFor();
    await boardAction(page, "Manage boards");
    const reloaded = page.getByRole("dialog", { name: "Boards" });
    const unpinSecond = reloaded.getByRole("button", { name: "Unpin Second" });
    await unpinSecond.waitFor();
    assert.equal(await unpinSecond.getAttribute("aria-pressed"), "true");
    assert.deepEqual(
      await reloaded.locator(".boards-manager-name").allInnerTexts().then((names) => names.map((name) => name.trim())),
      ["Second", "Custom"],
    );
  });

  it("reorders boards with touch-sized actions at phone width", async (t) => {
    const { page, origin, orderRequests } = await pathBoardFixture(t, 390);
    await page.goto(`${origin}/board`);
    await page.locator(".board-tab", { hasText: "Second" }).waitFor();
    await boardAction(page, "Manage boards");
    const manager = page.getByRole("dialog", { name: "Boards" });
    const moveUp = manager.getByRole("button", { name: "Move Second up" });
    const bounds = await moveUp.boundingBox();
    assert.ok(bounds && bounds.width >= 44 && bounds.height >= 44, JSON.stringify(bounds));
    const orderSaved = page.waitForResponse((response) => {
      const request = response.request();
      return new URL(response.url()).pathname.endsWith("/boards/order") &&
        request.method() === "PUT" &&
        JSON.stringify(request.postDataJSON().ids) === JSON.stringify(["custom-2", "custom-1"]);
    });
    await moveUp.tap();
    assert.equal((await orderSaved).status(), 204);
    await page.waitForFunction(() => document.querySelector(".boards-manager-name")?.textContent?.trim() === "Second");
    assert.deepEqual(orderRequests.at(-1), ["custom-2", "custom-1"]);
    await manager.getByRole("button", { name: "Done", exact: true }).tap();
    await page.reload();
    await page.locator(".board-page").waitFor();
    await boardAction(page, "Manage boards");
    assert.deepEqual(await page.locator(".boards-manager-name").allInnerTexts().then((names) => names.map((name) => name.trim())), ["Second", "Custom"]);
  });

  // Long board lists fit on screen: rows are dense on fine pointers, and dialogs cover the floating tracker.
  it("keeps Boards dialog rows compact and above the floating tracker", async (t) => {
    const { page, origin } = await pathBoardFixture(t);
    await page.goto(`${origin}/board`);
    await page.locator(".board-tab", { hasText: "Second" }).waitFor();
    const tracker = page.locator(".floating-tracker");
    await tracker.waitFor();

    await boardAction(page, "Manage boards");
    const manager = page.getByRole("dialog", { name: "Boards" });
    await manager.waitFor();
    const rows = await manager.locator(".boards-manager-list li").evaluateAll((items) => items.map((item) => item.getBoundingClientRect()));
    assert.ok(rows.length >= 2);
    for (const row of rows) assert.ok(row.height <= 32, `row height ${row.height}px should be at most 32px`);
    assert.ok(rows[1].top - rows[0].bottom <= 1, "rows should sit next to each other");

    const box = await tracker.boundingBox();
    const topmost = await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".dialog-backdrop")), { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    assert.ok(topmost, "the dialog backdrop should cover the floating tracker");
  });

  it("keeps a long Boards dialog scroll-contained with Done reachable on a phone", async (t) => {
    const { page, origin } = await pathBoardFixture(t, 390, 320, 20);
    await page.goto(`${origin}/board`);
    await page.getByRole("heading", { name: "Boards" }).waitFor();
    await page.locator("button.board-tab-more").tap();
    await page.getByRole("menu").getByRole("menuitem", { name: "Manage boards…" }).tap();

    const manager = page.getByRole("dialog", { name: "Boards" });
    await manager.waitFor();
    assert.equal(await manager.locator(".boards-manager-list li").count(), 20);
    const scrollState = await manager.evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      overflowY: getComputedStyle(element).overflowY,
      overscrollBehavior: getComputedStyle(element).overscrollBehaviorY,
    }));
    assert.ok(scrollState.scrollHeight > scrollState.clientHeight, JSON.stringify(scrollState));
    assert.equal(scrollState.overflowY, "auto");
    assert.equal(scrollState.overscrollBehavior, "contain");

    const done = manager.getByRole("button", { name: "Done", exact: true });
    const focusableCount = await manager.locator('button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]').count();
    let doneFocused = false;
    for (let index = 0; index < focusableCount + 2; index += 1) {
      if (await done.evaluate((element) => element === document.activeElement)) {
        doneFocused = true;
        break;
      }
      await page.keyboard.press("Tab");
    }
    assert.equal(doneFocused, true, "Tab reaches Done through the dialog controls");
    const focusState = await done.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const dialog = element.closest('[role="dialog"]');
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        inViewport: rect.top >= 0 && rect.bottom <= innerHeight,
        dialogScrolled: dialog.scrollTop > 0,
      };
    });
    assert.deepEqual(focusState, { outlineStyle: "solid", outlineWidth: "2px", inViewport: true, dialogScrolled: true });
    await done.tap();
    await manager.waitFor({ state: "detached" });
  });
});

// Board tabs never scroll sideways: the open board keeps a reserved first slot
// and boards that do not fit move into a More menu.
describe("board tab overflow", { concurrency: 4 }, () => {
  const names = ["Launch plan", "Research", "Hiring", "A board with a rather long name for its tab", "Ops", "Marketing", "Design system", "Finance", "Legal", "Support", "Roadmap", "Infra", "Mobile", "Sales"];
  async function overflowFixture(t, width = 1280, touch = width <= 390) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: touch, colorScheme: "light", reducedMotion: "reduce" });
    t.after(() => context.close());
    if (width <= 390) await requireTouchInput(t, context);
    const boards = names.map((name, index) => ({ id: `board-${index}`, name, archived: false, pathId: null, hidden: false, pinned: false }));
    await context.addInitScript(() => localStorage.setItem("know_token", "board-test-token"));
    await context.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace("/api/v1", "");
      let body = [];
      if (path === "/boards") body = url.searchParams.get("archived") === "true" ? [] : boards;
      else if (/^\/boards\/[^/]+\/statuses$/.test(path)) body = [{ id: `${path.split("/")[2]}-status`, name: "Backlog", position: 0, archived: false, cardSort: "MANUAL" }];
      else if (/^\/boards\/[^/]+\/cards\/page$/.test(path)) body = { items: [], nextCursor: null };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/board?board=board-0`);
    await page.locator(".board-tab-current .board-tab").waitFor();
    return page;
  }
  const tabNames = (page) => page.locator(".board-tabs .board-tab").evaluateAll((tabs) => tabs.filter((tab) => tab.checkVisibility()).map((tab) => tab.textContent.trim()));

  for (const width of [1280, 390]) {
    it(`fits the tabs without sideways scrolling and lists the rest under More (${width}px)`, async (t) => {
      const page = await overflowFixture(t, width);
      const tabs = page.locator(".board-tabs");
      assert.ok(await tabs.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), "Board tabs never scroll sideways");
      const more = page.getByRole("button", { name: /^More boards/ });
      await more.waitFor();
      const shown = await tabNames(page);
      assert.equal(shown[0], "Launch plan", "The open board comes first");
      await activate(more);
      const menu = page.getByRole("menu", { name: "More boards" });
      // On phones the menu also holds the views and Manage boards…
      const hidden = (await menu.getByRole("menuitem").allInnerTexts()).map((text) => text.trim()).filter((text) => text !== "Manage boards…");
      assert.ok(hidden.length > 0);
      assert.deepEqual([...shown, ...hidden].sort(), [...names].sort(), "Every board is either a tab or in More, once");
      for (const tab of await page.locator(".board-tabs .board-tab").all()) {
        if (!(await tab.isVisible())) continue;
        const box = await tab.boundingBox();
        const bar = await tabs.boundingBox();
        assert.ok(box.x + box.width <= bar.x + bar.width + 1, "Visible tabs sit fully inside the bar");
      }
    });
  }

  for (const width of [390, 1280]) {
    it(`opens the More menu right under its button (${width}px)`, async (t) => {
      const page = await overflowFixture(t, width);
      const more = page.getByRole("button", { name: /^More boards/ });
      await activate(more);
      const menu = page.getByRole("menu", { name: "More boards" });
      await menu.waitFor();
      const button = await more.boundingBox();
      const box = await menu.boundingBox();
      assert.ok(box.y >= button.y + button.height - 1 && box.y <= button.y + button.height + 8, `Menu top ${box.y} sits just below the button bottom ${button.y + button.height}`);
      assert.ok(Math.abs(box.x + box.width - (button.x + button.width)) <= 1, "Menu lines up with the button's right edge");
      assert.ok(box.x >= 0 && box.x + box.width <= width, "Menu stays on screen");
    });
  }

  it("does not leave a tapped-looking highlight on the tab that slides under a finger", async (t) => {
    const page = await overflowFixture(t, 820, true);
    const first = page.locator(".board-tab-list .board-tab").first();
    await first.tap();
    await page.waitForFunction(() => document.querySelector(".board-tab-current .board-tab")?.textContent?.trim() !== "Launch plan");
    const backgrounds = await page.locator(".board-tab-list .board-tab").evaluateAll((tabs) => tabs.map((tab) => getComputedStyle(tab).backgroundColor));
    assert.ok(backgrounds.every((color) => color === "rgba(0, 0, 0, 0)"), `Unselected tabs stay flat after a tap: ${backgrounds}`);
  });

  it("opens a board from More into the reserved first slot without shifting it", async (t) => {
    const page = await overflowFixture(t);
    const slot = page.locator(".board-tab-current");
    const before = await slot.boundingBox();
    await activate(page.getByRole("button", { name: /^More boards/ }));
    const menu = page.getByRole("menu", { name: "More boards" });
    await activate(menu.getByRole("menuitem", { name: "Sales" }));
    await menu.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.querySelector(".board-tab-current .board-tab")?.textContent?.trim() === "Sales");
    assert.equal(new URL(page.url()).searchParams.get("board"), "board-13");
    const after = await slot.boundingBox();
    assert.deepEqual([after.x, after.width], [before.x, before.width], "The reserved slot does not move or resize");
    assert.equal((await tabNames(page)).filter((name) => name === "Sales").length, 1);
    await activate(page.getByRole("button", { name: /^More boards/ }));
    assert.ok((await menu.getByRole("menuitem").allInnerTexts()).every((text) => text.trim() !== "Sales"));
  });

  it("works the More menu from the keyboard and closes it on an outside click", async (t) => {
    const page = await overflowFixture(t);
    const more = page.getByRole("button", { name: /^More boards/ });
    await more.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "More boards" });
    await menu.waitFor();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    assert.equal(await menu.getByRole("menuitem").first().evaluate((item) => document.activeElement === item), true, "Opening focuses the first item");
    await page.keyboard.press("ArrowDown");
    assert.equal(await menu.getByRole("menuitem").nth(1).evaluate((item) => document.activeElement === item), true);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.equal(await more.evaluate((button) => document.activeElement === button), true, "Escape returns focus to More");

    await activate(more);
    await menu.waitFor();
    await page.mouse.click(5, 600);
    await menu.waitFor({ state: "detached" });
  });

  it("shows a very long open board name truncated in its slot", async (t) => {
    const page = await overflowFixture(t);
    await activate(page.getByRole("button", { name: /^More boards/ }));
    const item = page.getByRole("menu", { name: "More boards" }).getByRole("menuitem", { name: "A board with a rather long name for its tab" });
    if (await item.count()) await activate(item);
    else await activate(page.locator(".board-tabs .board-tab", { hasText: "A board with a rather long" }));
    const current = page.locator(".board-tab-current .board-tab");
    await page.waitForFunction(() => document.querySelector(".board-tab-current .board-tab")?.textContent?.includes("rather long"));
    assert.equal(await current.getAttribute("title"), "A board with a rather long name for its tab");
    assert.ok(await current.evaluate((element) => element.scrollWidth > element.clientWidth), "The long name is truncated");
  });
});

describe("All boards view", { concurrency: 4 }, () => {
  // Two boards whose columns partly share names: Work (custom) and a path board with a long name.
  async function allBoardsFixture(t, width = 1280) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width <= 390, colorScheme: "light", reducedMotion: "reduce" });
    t.after(() => context.close());
    if (width <= 390) await requireTouchInput(t, context);
    await context.addInitScript(() => localStorage.setItem("know_token", "board-test-token"));
    const boards = [{ id: "work", name: "Work", archived: false, pathId: null, hidden: false, pinned: false }, { id: "home", name: "Home improvement projects for the whole year", archived: false, pathId: "path-1", hidden: false, pinned: false }];
    const statuses = [["w-todo", "work", "To Do"], ["w-done", "work", "Done"], ["h-todo", "home", "To do"], ["h-wait", "home", "Waiting"]].map(([id, boardId, name], index) => ({ id, boardId, name, position: index % 2, archived: false, cardSort: "MANUAL" }));
    const card = (id, boardId, statusId, position, extra = {}) => ({ id, boardId, statusId, title: id, body: "{}", priority: "MEDIUM", position, archived: false, pathIds: [], labelIds: [], createdAt: "", updatedAt: "t1", ...extra });
    const cards = [card("Work first", "work", "w-todo", 0), card("Work second", "work", "w-todo", 1, { priority: "URGENT" }), card("Home first", "home", "h-todo", 0, { pathIds: ["path-1"] })];
    const preferences = { theme: "light", kanbanWide: false, recentPathIds: [], lastCardBoardId: null };
    const boardReads = [];
    const columnSorts = {};
    const key = (name) => name.trim().toLowerCase();
    const columns = () => {
      const merged = [];
      for (const board of boards) for (const status of statuses.filter((item) => item.boardId === board.id && !item.archived).sort((a, b) => a.position - b.position)) {
        const column = merged.find((item) => key(item.name) === key(status.name));
        if (column) column.statuses.push(status); else merged.push({ name: status.name, cardSort: columnSorts[key(status.name)] || "MANUAL", statuses: [status] });
      }
      return merged;
    };
    const findOrCreate = (boardId, name) => {
      const existing = statuses.find((status) => status.boardId === boardId && !status.archived && key(status.name) === key(name));
      if (existing) return { status: existing, statusCreated: false };
      const status = { id: `${boardId}-${key(name)}`, boardId, name: name.trim(), position: statuses.filter((item) => item.boardId === boardId).length, archived: false, cardSort: "MANUAL" };
      statuses.push(status);
      return { status, statusCreated: true };
    };
    const renumber = (statusId) => cards.filter((item) => item.statusId === statusId && !item.archived).sort((a, b) => a.position - b.position).forEach((item, index) => { item.position = index; });
    await context.route("**/api/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname.replace("/api/v1", "");
      const method = request.method();
      let body = [];
      let status = 200;
      let match;
      if (method === "GET" && path.startsWith("/boards")) boardReads.push(`${path}${url.search}`);
      if (path === "/preferences") { if (method === "PUT") Object.assign(preferences, request.postDataJSON()); body = preferences; }
      else if (path === "/paths") body = [{ id: "path-1", name: "Home", color: "#12ab78", status: "ACTIVE", boardId: "home", boardHidden: false }];
      else if (path === "/labels") body = [];
      else if (path === "/timers/current") body = null;
      else if (path === "/timers/draft") body = {};
      else if (path === "/boards") body = url.searchParams.get("archived") === "true" ? [] : boards;
      else if (path === "/boards/all/columns") body = columns();
      else if (path === "/boards/all/columns/sort") { const input = request.postDataJSON(); columnSorts[key(input.name)] = input.cardSort; body = input; }
      else if (path === "/boards/all/columns/cards/page") {
        const column = columns().find((item) => key(item.name) === key(url.searchParams.get("name")));
        const ids = column ? column.statuses.map((item) => item.id) : [];
        body = { items: cards.filter((item) => ids.includes(item.statusId) && !item.archived).sort((a, b) => a.position - b.position || ids.indexOf(a.statusId) - ids.indexOf(b.statusId)), nextCursor: null };
      } else if ((match = path.match(/^\/boards\/([^/]+)\/statuses$/))) body = statuses.filter((item) => item.boardId === match[1]);
      else if ((match = path.match(/^\/boards\/([^/]+)\/cards\/page$/))) body = { items: cards.filter((item) => item.boardId === match[1] && item.statusId === url.searchParams.get("statusId")).sort((a, b) => a.position - b.position), nextCursor: null };
      else if ((match = path.match(/^\/boards\/([^/]+)\/cards\/in-column$/))) {
        const input = request.postDataJSON();
        const placed = findOrCreate(match[1], input.columnName);
        const created = card(`New ${cards.length}`, match[1], placed.status.id, cards.filter((item) => item.statusId === placed.status.id).length, { title: "" });
        cards.push(created);
        body = { card: created, ...placed };
        status = 201;
      } else if ((match = path.match(/^\/boards\/([^/]+)\/cards$/)) && method === "POST") {
        const input = request.postDataJSON();
        const created = card(`New ${cards.length}`, match[1], input.statusId, cards.filter((item) => item.statusId === input.statusId).length, { title: "" });
        cards.push(created);
        body = created;
        status = 201;
      } else if ((match = path.match(/^\/boards\/([^/]+)\/cards\/([^/]+)\/(move|move-to-column|transfer)$/))) {
        const moving = cards.find((item) => item.id === decodeURIComponent(match[2]));
        const input = request.postDataJSON();
        const source = moving.statusId;
        let placed;
        if (match[3] === "transfer") { const current = statuses.find((item) => item.id === moving.statusId); placed = findOrCreate(input.boardId, current.name); moving.boardId = input.boardId; moving.position = cards.filter((item) => item.statusId === placed.status.id).length; }
        else placed = match[3] === "move" ? { status: statuses.find((item) => item.id === input.statusId), statusCreated: false } : findOrCreate(match[1], input.columnName);
        const others = cards.filter((item) => item.statusId === placed.status.id && item.id !== moving.id).sort((a, b) => a.position - b.position);
        if (match[3] !== "transfer") { others.splice(Math.min(input.position, others.length), 0, moving); others.forEach((item, index) => { item.position = index; }); }
        moving.statusId = placed.status.id;
        renumber(source);
        body = match[3] === "move" ? moving : { card: moving, ...placed };
      } else if ((match = path.match(/^\/boards\/([^/]+)\/cards\/([^/]+)$/)) && method === "PUT") {
        const editing = cards.find((item) => item.id === decodeURIComponent(match[2]));
        Object.assign(editing, request.postDataJSON(), { updatedAt: `t${Date.now()}` });
        body = editing;
      }
      await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/board?board=work&view=kanban`);
    await page.getByRole("heading", { name: "Boards" }).waitFor();
    await page.locator(".board-card").first().waitFor();
    return { page, boardReads, preferences, statuses, cards };
  }

  const columnTitles = (page, index) => page.locator(".kanban-column").nth(index).locator(".board-card h3").allTextContents();
  async function dragCard(page, title, targetSelector) {
    await page.evaluate(({ title, targetSelector }) => {
      const source = [...document.querySelectorAll(".board-card")].find((item) => item.querySelector("h3")?.textContent === title);
      const target = document.querySelector(targetSelector);
      const dataTransfer = new DataTransfer();
      source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }));
    }, { title, targetSelector });
  }

  // AB-11, AB-12, AB-14, AB-19
  it("shows every board's cards in the All boards view", async (t) => {
    const { page, boardReads } = await allBoardsFixture(t);
    const all = page.getByRole("button", { name: "All boards" });
    assert.equal((await all.textContent()).trim(), "");
    await activate(all);
    await page.waitForURL(/board=all/);
    assert.equal(await all.getAttribute("aria-current"), "true");
    await page.locator(".kanban-column h2", { hasText: "Waiting" }).waitFor();
    assert.deepEqual(await page.locator(".kanban-column h2").allTextContents(), ["To Do", "Done", "Waiting"]);
    assert.deepEqual(await columnTitles(page, 0), ["Work first", "Home first", "Work second"], "Cards of different boards mix by position");
    assert.deepEqual(await page.locator(".kanban-column").first().locator(".board-card-board").allTextContents(), ["Work", "Home improvement projects for the whole year", "Work"]);
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));
    await page.screenshot({ path: join(screenshotDir, "all-boards-desktop.png"), fullPage: true });

    await activate(page.getByRole("button", { name: "Sort To Do: unsorted" }));
    await page.getByRole("button", { name: "Sort To Do: priority first" }).waitFor();

    await dragCard(page, "Work first", ".kanban-column:nth-child(3)");
    await page.getByText("Added “Waiting” to “Work”.").waitFor();
    await page.locator(".kanban-column").nth(2).getByRole("heading", { name: "Work first" }).waitFor();

    const reads = boardReads.length;
    await activate(page.getByRole("link", { name: "Paths" }));
    await page.waitForURL(/\/paths/);
    await page.goBack();
    await page.locator(".kanban-column").nth(2).getByRole("heading", { name: "Work first" }).waitFor();
    await activate(page.locator(".board-tab", { hasText: "Work" }));
    await page.locator(".kanban-column h2", { hasText: "Waiting" }).waitFor();
    assert.deepEqual(boardReads.slice(reads), [], "Coming back and switching to a loaded board fetches nothing");
  });

  // AB-12
  it("keeps the board badge on the priority row on a phone", async (t) => {
    const { page } = await allBoardsFixture(t, 390);
    const all = page.getByRole("button", { name: "All boards" });
    const box = await all.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, "The All boards button is a 44px target on phones");
    await activate(all);
    const homeCard = page.locator(".board-card", { hasText: "Home first" });
    await homeCard.waitFor();
    const badge = homeCard.locator(".board-card-board");
    const [badgeBox, priorityBox] = [await badge.boundingBox(), await homeCard.locator(".priority").boundingBox()];
    assert.ok(Math.abs(badgeBox.y + badgeBox.height / 2 - (priorityBox.y + priorityBox.height / 2)) <= 4, "The badge shares the priority's row");
    assert.ok(badgeBox.height <= 24, "The badge stays on one line");
    assert.ok(await homeCard.locator(".board-card-board-name").evaluate((element) => element.scrollWidth > element.clientWidth), "A long board name is truncated");
    const results = await new AxeBuilder({ page }).analyze();
    assert.equal(results.violations.length, 0, results.violations.map((item) => item.id).join(", "));
    await page.screenshot({ path: join(screenshotDir, "all-boards-mobile.png"), fullPage: true });
  });

  // BS-03, BS-04
  it("keeps the board state across pages and reloads", async (t) => {
    const { page, preferences } = await allBoardsFixture(t);
    await activate(page.getByRole("button", { name: "All boards" }));
    await activate(page.getByRole("button", { name: "Gantt" }));
    await activate(page.getByRole("button", { name: "Search cards" }));
    await page.locator("#board-search-input").fill("Home");
    for (let attempt = 0; attempt < 40 && preferences.board?.search !== "Home"; attempt += 1) await page.waitForTimeout(50);
    assert.deepEqual({ ...preferences.board, ganttFrom: Boolean(preferences.board.ganttFrom), ganttTo: Boolean(preferences.board.ganttTo) }, { boardId: null, view: "gantt", ganttFrom: true, ganttTo: true, ganttSorts: [], ganttShowPriority: false, ganttShowStatus: false, ganttShowPath: false, search: "Home" });
    const expected = { board: "all", view: "gantt", from: preferences.board.ganttFrom, to: preferences.board.ganttTo, q: "Home" };
    const query = () => Object.fromEntries(new URL(page.url()).searchParams);

    await activate(page.getByRole("link", { name: "Reports", exact: true }));
    await page.waitForURL(/\/reports/);
    await page.waitForTimeout(300);
    assert.equal(new URL(page.url()).search, "", "Leaving the board keeps its state off other pages");
    await activate(page.getByRole("link", { name: "Board", exact: true }));
    await page.waitForFunction(() => new URL(location.href).searchParams.get("q") === "Home");
    assert.deepEqual(query(), expected);
    assert.equal(await page.locator("#board-search-input").inputValue(), "Home");
    assert.equal(await page.getByRole("button", { name: "Choose board: All boards" }).getAttribute("aria-label"), "Choose board: All boards");

    // A fresh app load (a new session) restores the state the server stored.
    await page.goto(new URL("/board", page.url()).href);
    await page.waitForURL((url) => url.searchParams.get("q") === "Home");
    assert.deepEqual(query(), expected);
    assert.equal(await page.locator(".view-switch button.selected").textContent(), "Gantt");
  });

  // AB-16, AB-17
  it("adds and moves cards across boards from the All boards view", async (t) => {
    const { page, preferences } = await allBoardsFixture(t);
    await activate(page.getByRole("button", { name: "All boards" }));
    await activate(page.locator(".board-card", { hasText: "Home first" }));
    const editor = page.locator(".card-editor");
    assert.deepEqual(await editor.locator('select[name="status"] optgroup').evaluateAll((groups) => groups.map((group) => group.label)), ["Home improvement projects for the whole year", "Other columns"]);
    await editor.locator('select[name="board"]').selectOption("work");
    await page.locator(".kanban-column").first().locator(".board-card", { hasText: "Home first" }).locator(".board-card-board", { hasText: "Work" }).waitFor();
    assert.equal(preferences.lastCardBoardId, "work");
    await editor.locator('select[name="status"]').selectOption({ label: "Waiting" });
    await page.getByText("Added “Waiting” to “Work”.").waitFor();
    await activate(page.getByRole("button", { name: "Close card" }));
    await editor.waitFor({ state: "detached" });

    await activate(page.getByRole("button", { name: "Add card to Done" }));
    await editor.waitFor();
    assert.equal(await editor.locator('select[name="board"]').inputValue(), "work", "New cards go to the last chosen board");
    await activate(page.getByRole("button", { name: "Close card" }));
    await page.locator(".kanban-column").nth(1).locator(".board-card").first().waitFor();
  });
});

// Every Board dialog and menu: keyboard focus stays visible and unobscured,
// overscroll stays contained, and the dismiss action is reachable.
const tapOrClick = (locator, touch) => (touch ? locator.tap() : activate(locator));
async function openManager(page, touch) {
  const gear = page.getByRole("button", { name: "Manage boards", exact: true });
  if (await gear.isVisible().catch(() => false)) await tapOrClick(gear, touch);
  else {
    await tapOrClick(page.locator("button.board-tab-more"), touch);
    await tapOrClick(page.locator('.board-more-menu [role^="menuitem"]', { hasText: /^Manage boards/ }), touch);
  }
  return page.getByRole("dialog", { name: "Boards" });
}
async function openSettings(page, touch) {
  const name = (await page.locator(".board-tab.selected").innerText()).trim();
  await tapOrClick((await openManager(page, touch)).getByRole("button", { name, exact: true }), touch);
  return page.getByRole("dialog", { name: "Board settings" });
}
async function openCardEditor(page, touch) {
  await tapOrClick(page.locator(".board-card", { hasText: "Ship timeline" }), touch);
  return page.getByRole("dialog", { name: "Edit card" });
}
const boardOverlays = [
  { name: "Boards manager", open: async (page, touch) => {
    const overlay = await openManager(page, touch);
    return { overlay, close: overlay.getByRole("button", { name: "Done", exact: true }) };
  } },
  { name: "New board dialog", open: async (page, touch) => {
    await tapOrClick((await openManager(page, touch)).getByRole("button", { name: "Add board" }), touch);
    const overlay = page.getByRole("dialog", { name: "New board" });
    return { overlay, close: overlay.getByRole("button", { name: "Cancel", exact: true }) };
  } },
  { name: "Board settings dialog", open: async (page, touch) => {
    const overlay = await openSettings(page, touch);
    return { overlay, close: overlay.getByRole("button", { name: "Done", exact: true }) };
  } },
  { name: "Archive board confirmation", open: async (page, touch) => {
    await tapOrClick((await openSettings(page, touch)).getByRole("button", { name: "Archive board" }), touch);
    const overlay = page.getByRole("alertdialog", { name: "Archive board?" });
    return { overlay, close: overlay.getByRole("button", { name: "Cancel", exact: true }) };
  } },
  { name: "Archive status confirmation", open: async (page, touch) => {
    await tapOrClick((await openSettings(page, touch)).getByRole("button", { name: "Archive Backlog status" }), touch);
    const overlay = page.getByRole("alertdialog", { name: "Archive status?" });
    return { overlay, close: overlay.getByRole("button", { name: "Cancel", exact: true }) };
  } },
  { name: "Card editor", open: async (page, touch) => {
    const overlay = await openCardEditor(page, touch);
    return { overlay, close: overlay.getByRole("button", { name: "Close card" }) };
  } },
  { name: "Archive card confirmation", open: async (page, touch) => {
    await tapOrClick((await openCardEditor(page, touch)).getByRole("button", { name: "Archive card" }), touch);
    const overlay = page.getByRole("alertdialog", { name: "Archive card?" });
    return { overlay, close: overlay.getByRole("button", { name: "Cancel", exact: true }) };
  } },
  { name: "Board menu", phoneOnly: true, menu: async (page) => {
    await page.locator("button.board-tab-more").focus();
    await page.keyboard.press("ArrowDown");
    return page.locator(".board-more-menu");
  }, open: async (page, touch) => {
    await tapOrClick(page.locator("button.board-tab-more"), touch);
    return { overlay: page.locator(".board-more-menu"), close: "Escape" };
  } },
  { name: "Gantt board chooser menu", menu: async (page) => {
    await boardAction(page, "Gantt");
    await page.locator(".board-gantt-selector button.board-all-menu").focus();
    await page.keyboard.press("ArrowDown");
    return page.getByRole("menu", { name: "Choose board" });
  }, open: async (page, touch) => {
    await tapOrClick(page.locator(".board-gantt-selector button.board-all-menu"), touch);
    return { overlay: page.getByRole("menu", { name: "Choose board" }), close: "Escape" };
  } },
];

for (const { name, open, menu, phoneOnly } of boardOverlays) {
  for (const [width, height] of [[390, 320], [1440, 900]]) {
    if (phoneOnly && width > 390) continue;
    it(`keeps the Board ${name} focus visible, scroll contained, and closable at ${width}×${height}`, async (t) => {
      const touch = width <= 390;
      const { page } = await fixture(t, width);
      await page.setViewportSize({ width, height });
      const label = `Board ${name} at ${width}×${height}`;
      const problems = [];
      const markScope = (overlay) => overlay.evaluate((element) => {
        document.querySelectorAll("[data-audit-scope]").forEach((node) => delete node.dataset.auditScope);
        element.dataset.auditScope = "true";
      });
      // Menus use roving focus: open from the keyboard and cycle with ArrowDown.
      if (menu) {
        const overlay = await menu(page);
        await overlay.waitFor();
        await page.waitForTimeout(300);
        await markScope(overlay);
        problems.push(...await auditFocusCycle(page, label, { key: "ArrowDown", scope: '[data-audit-scope="true"]' }));
        await page.keyboard.press("Escape");
        await overlay.waitFor({ state: "hidden", timeout: 3000 }).catch(() => problems.push(`${label}: Escape did not close the menu`));
      }
      const { overlay, close } = await open(page, touch);
      await overlay.waitFor();
      await page.waitForTimeout(300);
      await markScope(overlay);
      if (!menu) problems.push(...await auditFocusCycle(page, label, { scope: '[data-audit-scope="true"]' }));
      problems.push(...await auditContainment(page, overlay, label));
      if (close === "Escape") {
        await page.keyboard.press("Escape");
        await overlay.waitFor({ state: "hidden", timeout: 3000 }).catch(() => problems.push(`${label}: Escape did not close the overlay`));
      } else {
        problems.push(...await auditCloseAction(page, overlay, close, label, { touch }));
      }
      assert.deepEqual(problems, [], `${label} problems`);
    });
  }
}

// A long Kanban column scrolls under its sticky header; keyboard focus moving
// through it in either direction must stay visible and uncovered.
for (const [width, height] of [[390, 844], [1440, 900]]) it(`keeps keyboard focus clear of sticky Kanban column headers at ${width}×${height}`, async (t) => {
  const { page } = await fixture(t, width, true);
  await page.setViewportSize({ width, height });
  await page.locator(".board-card", { hasText: "Dense card 1" }).first().waitFor();
  const problems = [];
  for (const key of ["Tab", "Shift+Tab"]) {
    await page.reload();
    await page.locator(".board-card", { hasText: "Dense card 1" }).first().waitFor();
    problems.push(...await auditFocusCycle(page, `Kanban at ${width}×${height}`, { key, limit: 200 }));
  }
  assert.deepEqual(problems, [], "Kanban focus problems");
});

// The Gantt timeline header is sticky over 40 scrolling rows.
for (const [width, height] of [[390, 844], [1440, 900]]) it(`keeps keyboard focus clear of the sticky Gantt timeline header at ${width}×${height}`, async (t) => {
  const { page } = await fixture(t, width);
  await page.setViewportSize({ width, height });
  await page.route("**/api/v1/boards/board-1/gantt*", (route) => route.fulfill({ json: Array.from({ length: 40 }, (_, i) => ({ ...cards[0], id: `focus-${i}`, title: `Focus card ${i}`, position: i })) }));
  await boardAction(page, "Gantt");
  await page.locator(".timeline-row").nth(39).waitFor();
  const problems = [];
  for (const key of ["Tab", "Shift+Tab"]) {
    await page.locator(".board-page-gantt").evaluate(() => document.activeElement?.blur());
    problems.push(...await auditFocusCycle(page, `Gantt at ${width}×${height}`, { key, limit: 300 }));
  }
  assert.deepEqual(problems, [], "Gantt focus problems");
});
