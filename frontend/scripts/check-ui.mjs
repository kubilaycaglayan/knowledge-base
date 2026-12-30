import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

// Isolated fixtures: no real credentials, backend writes, or personal data.
const out = mkdtempSync(join(tmpdir(), "knowledge-base-design-"));
const server = await createServer({
  server: { host: "127.0.0.1", port: 5191, strictPort: true },
});
await server.listen();
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_PATH || undefined,
  headless: true,
  args: ["--no-sandbox"],
});
const results = [];
const failures = [];
const date = new Date().toISOString().slice(0, 10);
const timestamp = `${date}T10:00:00Z`;
const routes = process.env.UI_ROUTES?.split(",") || [
  "/",
  "/sessions",
  "/paths",
  "/labels",
  "/timeline",
  "/calendar",
  "/notes",
  "/notes/note-a",
  "/reports",
  "/imports",
  "/auth",
];
function fixtures(state) {
  const long =
    state === "long"
      ? " ExtendedUnbrokenName".repeat(18).replaceAll(" ", "")
      : "";
  const empty = state === "empty";
  const paths = empty
    ? []
    : [
        {
          id: "path-a",
          name: "Distributed systems" + long,
          description:
            "Replication, consistency, and resilient services." + long,
          status: "ACTIVE",
          color: "#2188FF",
        },
        {
          id: "path-b",
          name: "Reading",
          description: "Books and chapter notes.",
          status: "ACTIVE",
          color: "#2E9D68",
        },
      ];
  const note = {
    id: "note-a",
    title: "Replication notes" + long,
    content: JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text:
                "Compare leader-based replication with leaderless designs." +
                long,
            },
          ],
        },
      ],
    }),
    contentText:
      "Compare leader-based replication with leaderless designs." + long,
    tags: ["systems" + long],
    createdAt: timestamp,
    updatedAt: timestamp,
    version: 1,
  };
  const notes = empty ? [] : [note];
  const labels = empty
    ? []
    : [
        {
          id: "label-a",
          name: "Study day" + long,
          color: "#2878D5",
          scopes: ["CALENDAR", "TIME_ENTRY"],
        },
      ];
  const sessions = empty
    ? []
    : [
        {
          id: "entry-a",
          pathId: "path-a",
          labelIds: ["label-a"],
          labels,
          description: "Replication and consistency models" + long,
          source: "WEB",
          startedAt: timestamp,
          endedAt: `${date}T11:00:00Z`,
          durationSeconds: 3600,
          running: false,
        },
      ];
  const assignments = labels.map((label) => ({
    ...label,
    labelId: label.id,
    portion: 1,
  }));
  const categories = paths.map((path, index) => ({
    id: path.id,
    label: path.name,
    seconds: 3600 - index * 1800,
  }));
  const days = [
    {
      date,
      totalSeconds: empty ? 0 : 5400,
      paths: categories,
      sessionLabels: [],
      calendarNote: empty ? "" : "Finished the chapter." + long,
      calendarLabels: labels.map((label) => ({
        ...label,
        label: label.name,
        portion: 1,
      })),
    },
  ];
  if (state === "dense") {
    for (let index = 1; index < 60; index++) {
      paths.push({
        ...paths[0],
        id: `path-${index}`,
        name: `Learning path ${index}`,
      });
      notes.push({
        ...note,
        id: `note-${index}`,
        title: `Research notes ${index}`,
      });
      sessions.push({
        ...sessions[0],
        id: `entry-${index}`,
        description: `Reading session ${index}`,
      });
    }
  }
  return {
    paths,
    note,
    notes,
    sessions,
    labels,
    assignments,
    categories,
    days,
  };
}
async function check(page, label, screenshot = true) {
  // Visit virtualized rows so their remembered sizes settle before axe compares
  // foreground/background geometry. Keep content-visibility enabled throughout.
  const rows = page.locator(".session-card, .note-row, .path-list > article");
  if ((await rows.count()) > 50) {
    const position = await page.evaluate(() => scrollY);
    for (const row of await rows.all()) {
      await row.scrollIntoViewIfNeeded();
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
    }
    await page.evaluate((y) => scrollTo(0, y), position);
  }
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const dimensions = await page.evaluate(() => ({
    viewport: innerWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  if (dimensions.scroll > dimensions.viewport)
    failures.push({
      label,
      overflow: dimensions,
      elements: await page.evaluate(() =>
        Array.from(document.querySelectorAll("main *"))
          .filter((e) => e.getBoundingClientRect().right > innerWidth)
          .slice(0, 12)
          .map((e) => ({
            tag: e.tagName,
            class: e.className,
            width: e.getBoundingClientRect().width,
          })),
      ),
    });
  const errors = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  const violations = errors.violations.map((v) => ({
    id: v.id,
    nodes: v.nodes.map((n) => ({
      target: n.target,
      summary: n.failureSummary,
    })),
  }));
  if (violations.length) failures.push({ label, violations });
  if (screenshot)
    await page.screenshot({
      path: join(out, `${label}.png`),
      fullPage: true,
      animations: "disabled",
    });
  results.push({ label, ...dimensions, violations: violations.length });
}
async function runScenario(mode, state) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1050 },
        colorScheme: mode,
        reducedMotion: "reduce",
      });
      try {
      context.setDefaultTimeout(15000);
      await context.addInitScript(() => {
        if (!sessionStorage.getItem("design-fixture-initialized")) {
          localStorage.setItem("know_token", "isolated-design-fixture");
          sessionStorage.setItem("design-fixture-initialized", "true");
        }
      });
      await context.route("https://accounts.google.com/**", (route) =>
        route.abort(),
      );
      const f = fixtures(state);
      await context.route("**/api/**", async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname.replace("/api/v1", "");
        if (state === "error" && !path.startsWith("/auth"))
          return route.fulfill({
            status: 503,
            contentType: "application/json",
            body: "{}",
          });
        let data = [];
        if (path === "/preferences")
          data = {
            theme: mode,
            kanbanWide: false,
            ganttWide: false,
            recentPathIds: [],
          };
        if (path === "/paths") data = f.paths;
        if (path === "/notes")
          data = url.search
            ? {
                items: f.notes,
                page: 0,
                size: 20,
                totalItems: f.notes.length,
                totalPages: 1,
              }
            : f.notes;
        if (path === "/notes/note-a") data = f.note;
        if (path === "/notes/labels")
          data = [{ id: "label-a", name: "systems" }];
        if (path === "/time-entries")
          data = url.search
            ? {
                sessions: f.sessions,
                page: 0,
                totalPages: 2,
                totalSessions: f.sessions.length,
              }
            : f.sessions;
        if (path === "/timers/current") data = null;
        if (path === "/statistics")
          data = {
            todaySeconds: state === "empty" ? 0 : 5400,
            weekSeconds: state === "empty" ? 0 : 29700,
            monthSeconds: state === "empty" ? 0 : 116100,
            weekByPath: state === "empty" ? {} : { "path-a": 18900 },
            recentProgressChanges: [],
          };
        if (path === "/activities")
          data =
            state === "empty"
              ? []
              : [
                  {
                    id: "activity-a",
                    type: "TIME_TRACKED",
                    pathId: "path-a",
                    title: "Replication and consistency models",
                    detail: "Read and annotate the replication chapter.",
                    occurredAt: timestamp,
                  },
                ];
        if (path === "/labels") data = f.labels;
        if (path === "/calendar/labels") data = f.labels;
        if (path === "/calendar/days")
          data = [
            {
              date,
              note: state === "empty" ? "" : "Finished the chapter.",
              labels: f.assignments,
            },
          ];
        if (path === "/reports")
          data = {
            period: "WEEK",
            from: date,
            to: date,
            totalSeconds: 5400,
            days: f.days,
            paths: f.categories,
            sessionLabels: [],
            calendarLabels: f.labels.map((label) => ({
              ...label,
              label: label.name,
              days: 1,
              markers: 0,
            })),
          };
        if (path === "/imports/clockify/batches")
          data =
            state === "empty"
              ? []
              : [
                  {
                    id: "batch-a",
                    imported: 8,
                    skipped: 1,
                    createdPaths: 2,
                    source: "CLOCKIFY",
                    createdAt: timestamp,
                  },
                ];
        if (path === "/paths/path-a/summary")
          data = { path: f.paths[0], trackedSeconds: 5400, recentActivity: [] };
        if (path === "/auth/config") data = { googleClientId: null };
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(data),
        });
      });
      const page = await context.newPage();
      const shellGeometry = new Map();
      page.on("pageerror", (error) =>
        failures.push({ mode, state, error: error.message }),
      );
      for (const path of routes) {
        if (path === "/auth") {
          await page.evaluate(() => localStorage.removeItem("know_token"));
          await page.goto("http://127.0.0.1:5191/");
          await page.locator(".landing-root").waitFor();
        } else await page.goto(`http://127.0.0.1:5191${path}`);
        if (path !== "/" && path !== "/sessions" && path !== "/auth")
          await page.locator(path === "/labels" ? "#label-list-title" : "main h1").waitFor();
        await page.waitForLoadState("networkidle");
        const widths =
          state === "populated" || state === "long"
            ? [1440, 1024, 390, 320, 2560]
            : [390];
        for (const width of widths) {
          await page.setViewportSize({
            width,
            height: width < 700 ? 844 : 1050,
          });
          await page.waitForFunction(() =>
            Array.from(document.querySelectorAll(".echarts")).every(
              (chart) =>
                !chart.querySelector("svg") ||
                Math.abs(
                  chart.querySelector("svg").getBoundingClientRect().width -
                    chart.getBoundingClientRect().width,
                ) < 2,
            ),
          );
          const geometry = await page.evaluate(() => {
            const header = document.querySelector(".dashboard-shell > header");
            const main = document.querySelector(".dashboard-shell > main");
            if (!header || !main) return null;
            const headerRect = header.getBoundingClientRect();
            const mainRect = main.getBoundingClientRect();
            return {
              headerLeft: headerRect.left,
              headerRight: headerRect.right,
              mainLeft: mainRect.left,
              mainRight: mainRect.right,
            };
          });
          if (geometry) {
            const previous = shellGeometry.get(width);
            if (
              previous &&
              Object.keys(geometry).some(
                (key) => Math.abs(geometry[key] - previous[key]) > 1,
              )
            ) {
              failures.push({
                label: `${mode}-${state}-${width}-shell-alignment`,
                previous,
                geometry,
              });
            }
            shellGeometry.set(width, geometry);
          }
          const label = `${mode}-${state}-${path === "/" ? "overview" : path.slice(1).replaceAll("/", "-")}-${width}`;
          // Full axe audit at desktop and mobile; other sizes check geometry.
          if (width === 1440 || width === 390) await check(page, label);
          else {
            const overflow = await page.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            );
            if (overflow) {
              failures.push({
                label,
                overflow,
                elements: await page.evaluate(() =>
                  Array.from(document.querySelectorAll("body *"))
                    .filter(
                      (e) =>
                        e.getBoundingClientRect().right > innerWidth ||
                        e.scrollWidth > e.clientWidth + 1,
                    )
                    .slice(0, 20)
                    .map((e) => ({
                      tag: e.tagName,
                      class: e.className,
                      width: e.getBoundingClientRect().width,
                      scroll: e.scrollWidth,
                    })),
                ),
              });
              await page.screenshot({
                path: join(out, `${label}.png`),
                fullPage: true,
              });
            }
          }
        }
        if (state === "populated") {
          await page.setViewportSize({ width: 390, height: 844 });
          if (path === "/labels") {
            await page.locator("body").press("/");
            const search = page.getByRole("searchbox", { name: "Search labels" });
            assert.equal(await search.evaluate(el => el === document.activeElement), true);
            await search.fill("no-matching-label-smoke");
            await page.getByText("No labels match your search.").waitFor();
            await page.waitForURL(url => url.searchParams.get("q") === "no-matching-label-smoke");
            await search.press("Escape");
            await page.locator(".label-row").first().waitFor();
            await page.waitForURL(url => !url.searchParams.has("q"));
          }
          if (path === "/paths") {
            await page
              .getByRole("button", { name: "History", exact: true })
              .first()
              .click();
            await page.locator(".path-history-dialog").waitFor();
            await check(page, `${mode}-path-history`);
            await page.getByRole("button", { name: "Close", exact: true }).click();
            await page
              .getByRole("button", { name: "Edit", exact: true })
              .first()
              .click();
            await check(page, `${mode}-path-edit`);
          }
          if (path === "/sessions") {
            await page
              .getByRole("button", { name: "Edit", exact: true })
              .click();
            await check(page, `${mode}-session-edit`);
          }
          if (path === "/notes/note-a") {
            await page
              .getByRole("textbox", { name: "Note content", exact: true })
              .waitFor();
            assert.match(
              await page
                .getByRole("textbox", { name: "Note content", exact: true })
                .innerText(),
              /Compare leader-based/,
            );
          }
          if (path === "/reports") {
            await page.locator(".dp__input").click();
            await check(page, `${mode}-date-picker`);
            await page.keyboard.press("Escape");
          }
          if (path === "/") {
            await page.getByRole("button", { name: "Open label picker" }).click();
            await page.getByRole("combobox", { name: "Search session labels" }).waitFor();
            await page.getByRole("listbox", { name: "Available labels" }).waitFor();
            await check(page, `${mode}-label-menu`);
            await page.keyboard.press("Escape");
          }
          if (path === "/auth") {
            await page
              .getByRole("banner")
              .getByRole("button", { name: "Sign in", exact: true })
              .click();
            await page.locator(".auth").waitFor();
            await check(page, `${mode}-auth-modal-390`);
            await page.setViewportSize({ width: 1440, height: 1050 });
            await check(page, `${mode}-auth-modal-1440`);
            await page.setViewportSize({ width: 390, height: 844 });
            await page.locator(".auth .primary").hover();
            await check(page, `${mode}-control-hover`);
            await page.keyboard.press("Tab");
            assert.equal(await page.locator(":focus-visible").count(), 1);
            await check(page, `${mode}-keyboard-focus`);
            await page.keyboard.press("Escape");
          }
        }
      }
      } finally {
        await context.close();
      }
      console.log(`Reviewed ${mode} / ${state}`);
}

try {
  const modes = ["light", "dark"];
  const states = process.env.UI_STATES?.split(",") || [
    "populated",
    "empty",
    "long",
    "dense",
    "error",
  ];
  const scenarios = modes.flatMap((mode) => states.map((state) => ({ mode, state })));
  const requestedConcurrency = Number(process.env.UI_CONCURRENCY || 10);
  assert(Number.isInteger(requestedConcurrency) && requestedConcurrency > 0, "UI_CONCURRENCY must be a positive integer");

  // Let Vite discover and prebundle route-level lazy imports before parallel
  // pages start. Otherwise the first visits can trigger a dependency reload
  // that destroys an in-flight page context on slower CI runners.
  const warmupContext = await browser.newContext();
  try {
    await warmupContext.route("**/api/**", (route) =>
      route.fulfill({ contentType: "application/json", body: "{}" }),
    );
    const warmupPage = await warmupContext.newPage();
    for (const path of routes) {
      if (path === "/auth") {
        await warmupPage.evaluate(() => localStorage.removeItem("know_token"));
        await warmupPage.goto("http://127.0.0.1:5191/");
      } else {
        await warmupPage.goto(`http://127.0.0.1:5191${path}`);
      }
      await warmupPage.waitForLoadState("networkidle");
    }
  } finally {
    await warmupContext.close();
  }

  let nextScenario = 0;
  await Promise.all(
    Array.from({ length: Math.min(requestedConcurrency, scenarios.length) }, async () => {
      while (nextScenario < scenarios.length) {
        const scenario = scenarios[nextScenario++];
        try {
          await runScenario(scenario.mode, scenario.state);
        } catch (error) {
          failures.push({
            label: `${scenario.mode}-${scenario.state}-scenario-error`,
            error: error instanceof Error ? error.stack || error.message : String(error),
          });
        }
      }
    }),
  );

  // Saved preference beats the system default and survives reload/navigation.
  const context = await browser.newContext({ colorScheme: "dark" });
  const page = await context.newPage();
  await page.route("**/api/**", (route) =>
    route.fulfill({ contentType: "application/json", body: "{}" }),
  );
  await page.route("https://accounts.google.com/**", (route) => route.abort());
  await page.goto("http://127.0.0.1:5191/");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await page.locator("button.theme-toggle").click();
  await page.reload();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await page.locator("button.theme-toggle").click();
  await page.reload();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await page.keyboard.press("Tab");
  assert(
    await page
      .locator(".dashboard-skip")
      .evaluate((e) => e === document.activeElement),
  );
  await page.keyboard.press("Enter");
  assert(
    await page.locator("main").evaluate((e) => e === document.activeElement),
  );
  await context.close();
} finally {
  writeFileSync(
    join(out, "results.json"),
    JSON.stringify({ results, failures }, null, 2),
  );
  console.log(
    `UI evidence: ${out}; ${results.length} audits, ${failures.length} failures`,
  );
  await browser.close();
  await server.close();
}
assert.equal(failures.length, 0, JSON.stringify(failures, null, 2));
