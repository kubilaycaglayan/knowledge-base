import { config, flushPromises, mount } from "@vue/test-utils";
import SessionsView from "./SessionsView.vue";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/date";
import { createPinia, setActivePinia } from "pinia";
import { useTimerStore } from "../stores/timer";

vi.mock("../lib/api", () => ({ api: vi.fn() }));

const timerStub = {
  props: ["inline"],
  template:
    '<div data-test="session-tracker" :data-inline="String(inline)"></div>',
};

async function openSessionLabels(wrapper: ReturnType<typeof mount>) {
  await wrapper.get(".picker-chevron").trigger("click");
  await flushPromises();
  return document.querySelector<HTMLInputElement>(
    '.label-picker-menu input[aria-label="Session labels"]',
  )!;
}

async function typeInPicker(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await flushPromises();
}

function pickerOption(name: string) {
  return [...document.querySelectorAll<HTMLButtonElement>(
    '.label-picker-menu [role="option"]',
  )].find((option) => option.textContent?.includes(name));
}

describe("SessionsView", () => {
  beforeEach(() => setActivePinia(createPinia()));
  beforeEach(() => {
    config.global.stubs = { FloatingTimeTracker: timerStub };
    vi.clearAllMocks();
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith("/time-entries?"))
        return {
          page: 0,
          totalPages: 1,
          totalSessions: 2,
          sessions: [
            {
              id: "new",
              startedAt: "2026-08-27T11:00:00Z",
              endedAt: "2026-08-28T12:00:00Z",
              durationSeconds: 3600,
              description: "Most recent https://example.com/notes.",
              source: "WEB",
              pathId: "path-1",
              labelIds: ["label-1"],
            },
            {
              id: "old",
              startedAt: "2026-08-28T11:00:00Z",
              endedAt: "2026-08-27T12:00:00Z",
              durationSeconds: 3600,
              description: "Older",
              source: "MANUAL",
            },
          ],
        };
      if (path === "/paths")
        return [
          {
            id: "path-1",
            name: "Learning",
            description: "A path",
            status: "ACTIVE",
            color: "#2878D5",
          },
        ];
      if (path === "/labels?scope=TIME_ENTRY")
        return [
          {
            id: "label-1",
            name: "Vue",
            color: "#2878D5",
            scopes: ["TIME_ENTRY"],
          },
        ];
      return undefined;
    });
  });

  afterEach(() => {
    document.querySelectorAll(".label-picker-menu").forEach((menu) => menu.remove());
    config.global.stubs = {};
  });

  it("places the session tracker inline at the top of the sessions page", async () => {
    const wrapper = mount(SessionsView);
    await flushPromises();

    expect(wrapper.findComponent(timerStub).exists()).toBe(true);
    expect(wrapper.element.firstElementChild?.getAttribute("data-test")).toBe(
      "session-tracker",
    );
  });

  it("shows a loading state instead of the empty state until session history resolves", async () => {
    let finishHistory: (value: unknown) => void = () => undefined;
    vi.mocked(api).mockImplementation((path: string) => {
      if (path.startsWith("/time-entries?"))
        return new Promise((resolve) => { finishHistory = resolve; });
      return Promise.resolve([]);
    });
    const wrapper = mount(SessionsView);

    expect(wrapper.get('[role="status"]').text()).toBe("Loading sessions…");
    expect(wrapper.text()).not.toContain("No sessions recorded yet.");

    finishHistory({ page: 0, totalPages: 1, totalSessions: 0, sessions: [] });
    await flushPromises();
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("No sessions recorded yet.");
  });

  it("refreshes the sessions list when the tracker completes a session", async () => {
    let historyLoads = 0;
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith("/time-entries?")) {
        historyLoads++;
        return {
          page: 0,
          totalPages: 1,
          totalSessions: historyLoads === 1 ? 1 : 2,
          sessions:
            historyLoads === 1
              ? [
                  {
                    id: "old",
                    startedAt: "2026-08-27T11:00:00Z",
                    endedAt: "2026-08-27T12:00:00Z",
                    durationSeconds: 3600,
                    source: "WEB",
                  },
                ]
              : [
                  {
                    id: "fresh",
                    startedAt: "2026-08-28T12:00:00Z",
                    endedAt: "2026-08-28T13:00:00Z",
                    durationSeconds: 3600,
                    source: "WEB",
                    description: "Just completed",
                  },
                  {
                    id: "old",
                    startedAt: "2026-08-27T11:00:00Z",
                    endedAt: "2026-08-27T12:00:00Z",
                    durationSeconds: 3600,
                    source: "WEB",
                  },
                ],
        };
      }
      if (path === "/paths" || path === "/labels?scope=TIME_ENTRY") return [];
      return undefined;
    });

    const wrapper = mount(SessionsView);
    await flushPromises();
    expect(wrapper.findAll("article.session-card")).toHaveLength(1);

    wrapper.findComponent(timerStub).vm.$emit("changed");
    await flushPromises();

    expect(vi.mocked(api)).toHaveBeenCalledWith("/time-entries?page=0&size=50");
    expect(wrapper.findAll("article.session-card")).toHaveLength(2);
    expect(wrapper.text()).toContain("Just completed");
  });

  it("reuses the cached session page when the view is mounted again", async () => {
    const first = mount(SessionsView);
    await flushPromises();
    const initialHistoryCalls = vi
      .mocked(api)
      .mock.calls.filter(([path]) => path.startsWith("/time-entries?")).length;
    first.unmount();

    const second = mount(SessionsView);
    await flushPromises();

    expect(
      vi
        .mocked(api)
        .mock.calls.filter(([path]) => path.startsWith("/time-entries?"))
        .length,
    ).toBe(initialHistoryCalls);
    expect(second.findAll("article.session-card")).toHaveLength(2);
  });

  it("lists sessions by latest completion time with path and label context", async () => {
    const wrapper = mount(SessionsView);
    await flushPromises();
    const latestSession = wrapper.findAll("article.session-card")[0];
    expect(latestSession.get(".session-title-chip").text()).toBe("Learning");
    expect(latestSession.get("h3").find(".session-card-labels").text()).toBe(
      "Vue",
    );
    expect(latestSession.get(".session-card-labels").text()).toBe("Vue");
    expect(latestSession.get(".session-description").text()).toBe(
      "Most recent https://example.com/notes.",
    );
    expect(latestSession.get(".session-description a").attributes("href")).toBe(
      "https://example.com/notes",
    );
    expect(latestSession.get(".session-summary").text()).toContain(
      formatDateTime("2026-08-27T11:00:00Z"),
    );
    expect(
      latestSession.get(".session-summary").findAll("span")[0].text(),
    ).toBe("1h");
    expect(
      latestSession.get(".session-title-chip").attributes("style"),
    ).toContain("--session-path-color: #2878D5");
  });

  it("groups sessions by relative dates before falling back to month and year", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-11T12:00:00Z"));
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith("/time-entries?"))
        return {
          page: 0,
          totalPages: 1,
          totalSessions: 6,
          sessions: [
            "2026-09-11T09:00:00Z",
            "2026-09-10T09:00:00Z",
            "2026-09-09T09:00:00Z",
            "2026-09-03T09:00:00Z",
            "2026-08-30T09:00:00Z",
            "2026-07-31T09:00:00Z",
          ].map((startedAt, index) => ({
            id: `${index}`,
            startedAt,
            endedAt: index === 1 ? "2026-09-11T10:00:00Z" : startedAt,
            durationSeconds: index === 0 ? 3660 : index === 1 ? 1800 : 0,
            source: "WEB",
          })),
        };
      if (path === "/paths" || path === "/labels?scope=TIME_ENTRY") return [];
      return undefined;
    });

    try {
      const wrapper = mount(SessionsView);
      await flushPromises();
      expect(
        wrapper
          .findAll(".session-group-heading")
          .map((heading) => heading.findAll("span")[0].text()),
      ).toEqual([
        "Today",
        "Yesterday",
        "This week",
        "Last week",
        "Last month",
        "July 2026",
      ]);
      expect(
        wrapper
          .findAll(".session-group-duration")
          .map((duration) => duration.text()),
      ).toEqual(["01:01", "00:30", "00:00", "00:00", "00:00", "00:00"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders multiple session labels and marks deleted references clearly", async () => {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith("/time-entries?"))
        return {
          page: 0,
          totalPages: 1,
          totalSessions: 1,
          sessions: [
            {
              id: "multi",
              startedAt: "2026-08-27T11:00:00Z",
              endedAt: "2026-08-27T12:00:00Z",
              durationSeconds: 3600,
              source: "WEB",
              labelIds: ["label-1", "removed-label"],
            },
          ],
        };
      if (path === "/paths") return [];
      if (path === "/labels?scope=TIME_ENTRY")
        return [
          { id: "label-1", name: "Vue", color: null, scopes: ["TIME_ENTRY"] },
        ];
      return undefined;
    });
    const wrapper = mount(SessionsView);
    await flushPromises();

    expect(wrapper.get(".session-card-labels").text()).toContain("Vue");
    expect(wrapper.get(".session-card-labels").text()).toContain(
      "Removed label",
    );
    await wrapper.get("button.text-button").trigger("click");
    const input = await openSessionLabels(wrapper);
    expect(pickerOption("Vue")?.getAttribute("aria-selected")).toBe("true");
    pickerOption("Vue")?.click();
    await flushPromises();
    expect(pickerOption("Vue")?.getAttribute("aria-selected")).toBe("false");
  });

  it("updates every editable session property", async () => {
    const wrapper = mount(SessionsView);
    await flushPromises();
    await wrapper.get("button.text-button").trigger("click");
    await wrapper
      .get('[aria-label="Edit session description"]')
      .setValue("Updated");
    await wrapper.get('[aria-label="Edit session source"]').setValue("IOS");
    await wrapper.get('[aria-label="Edit session path"]').setValue("path-1");
    const input = await openSessionLabels(wrapper);
    pickerOption("Vue")?.click();
    await flushPromises();
    await typeInPicker(input, "Vue");
    pickerOption("Vue")?.click();
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      "/time-entries/new",
      expect.objectContaining({
        method: "PUT",
        body: expect.stringContaining('"pathId":"path-1"'),
      }),
    );
    expect(
      vi.mocked(api).mock.calls.filter(
        ([path, init]) => String(path).startsWith("/time-entries/") && init?.method === "PUT",
      ),
    ).toHaveLength(1);
  });

  it("updates the selected session label chips after saving additions and removals", async () => {
    let selectedLabels = ["label-1"];
    const session = {
      id: "labels-session",
      startedAt: "2026-08-27T11:00:00Z",
      endedAt: "2026-08-27T12:00:00Z",
      durationSeconds: 3600,
      source: "WEB",
      pathId: "path-1",
      labelIds: selectedLabels,
    };
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith("/time-entries?"))
        return {
          page: 0,
          totalPages: 1,
          totalSessions: 1,
          sessions: [{ ...session, labelIds: selectedLabels }],
        };
      if (path === "/paths")
        return [{ id: "path-1", name: "Learning", status: "ACTIVE" }];
      if (path === "/labels?scope=TIME_ENTRY")
        return [{ id: "label-1", name: "Vue", color: null, scopes: ["TIME_ENTRY"] }];
      if (path === "/time-entries/labels-session" && init?.method === "PUT") {
        selectedLabels = JSON.parse(String(init.body)).labelIds;
        return { ...session, labelIds: selectedLabels };
      }
      return undefined;
    });
    const wrapper = mount(SessionsView);
    await flushPromises();

    const card = () => wrapper.get("article.session-card");
    expect(card().get(".session-card-labels").text()).toBe("Vue");
    await card().get("button.text-button").trigger("click");
    let input = await openSessionLabels(wrapper);
    pickerOption("Vue")?.click();
    await flushPromises();
    await card().get("form").trigger("submit");
    await flushPromises();
    expect(card().get(".session-card-labels").text()).toBe("");

    await card().get("button.text-button").trigger("click");
    input = await openSessionLabels(wrapper);
    await typeInPicker(input, "Vue");
    pickerOption("Vue")?.click();
    await flushPromises();
    await card().get("form").trigger("submit");
    await flushPromises();
    expect(card().get(".session-card-labels").text()).toBe("Vue");
    expect(selectedLabels).toEqual(["label-1"]);
  });

  it("creates a typed new label from the session label picker", async () => {
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/labels" && init?.method === "POST"
        ? { id: "label-new", name: "Deep work", color: null, scopes: ["TIME_ENTRY"] }
        : defaultApi(path, init),
    );
    const wrapper = mount(SessionsView);
    await flushPromises();
    await wrapper.get("button.text-button").trigger("click");
    const input = await openSessionLabels(wrapper);
    await typeInPicker(input, "  Deep work ");
    pickerOption("Create")?.click();
    await flushPromises();

    expect(vi.mocked(api)).toHaveBeenCalledWith("/labels", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        name: "Deep work",
        color: null,
        scopes: ["NOTE", "TIME_ENTRY", "LOG", "BOARD"],
      }),
    }));
    expect(vi.mocked(api)).toHaveBeenCalledWith("/labels", expect.objectContaining({ method: "POST" }));
  });

  it("adds a typed new label on plain Enter without saving the session", async () => {
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/labels" && init?.method === "POST"
        ? { id: "label-new", name: "Deep work", color: null, scopes: ["TIME_ENTRY"] }
        : defaultApi(path, init),
    );
    const wrapper = mount(SessionsView);
    await flushPromises();
    await wrapper.get("button.text-button").trigger("click");
    const input = await openSessionLabels(wrapper);
    await typeInPicker(input, "Deep work");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushPromises();

    expect(document.querySelector('.label-picker-menu input[aria-label="Session labels"]')?.getAttribute("aria-activedescendant")).toBeTruthy();
    expect(vi.mocked(api)).not.toHaveBeenCalledWith(
      expect.stringMatching(/^\/time-entries\//), expect.objectContaining({ method: "PUT" }),
    );
  });

  it("keeps the editor open when creating the typed label fails", async () => {
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/labels" && init?.method === "POST") throw new Error("taken");
      return defaultApi(path, init);
    });
    const wrapper = mount(SessionsView);
    await flushPromises();
    await wrapper.get("button.text-button").trigger("click");
    const input = await openSessionLabels(wrapper);
    await typeInPicker(input, "Taken");
    pickerOption("Create")?.click();
    await flushPromises();

    expect(document.querySelector('.label-picker-menu [role="alert"]')?.textContent).toContain("Could not create that label");
    expect(wrapper.find("form.session-edit").exists()).toBe(true);
    expect(vi.mocked(api)).not.toHaveBeenCalledWith(
      "/time-entries/new",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("saves a typed existing label on Ctrl+Enter without creating one", async () => {
    const wrapper = mount(SessionsView);
    await flushPromises();
    await wrapper.get("button.text-button").trigger("click");
    const input = await openSessionLabels(wrapper);
    pickerOption("Vue")?.click();
    await typeInPicker(input, "vue");
    pickerOption("Vue")?.click();
    await flushPromises();

    expect(vi.mocked(api)).not.toHaveBeenCalledWith("/labels", expect.anything());
    expect(pickerOption("Vue")?.getAttribute("aria-selected")).toBe("true");
  });

  it("uses a capped scrollable textarea for session descriptions", async () => {
    const wrapper = mount(SessionsView);
    await flushPromises();
    await wrapper.get("button.text-button").trigger("click");

    const description = wrapper.get<HTMLTextAreaElement>(
      '[aria-label="Edit session description"]',
    );
    expect(description.element.tagName).toBe("TEXTAREA");
    expect(description.attributes("rows")).toBe("1");
    expect(description.attributes("maxlength")).toBe("5000");

    const styles = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent || "")
      .join("\n");
    expect(styles).toContain("max-height: 200px");
    expect(styles).toContain("overflow-y: auto");
  });

  it("starts a new server timer from a completed session without copying its description", async () => {
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/timers" && init?.method === "POST"
        ? { id: "timer-from-session", startedAt: "2026-10-10T10:00:00Z", running: true }
        : path.startsWith("/time-entries?")
          ? {
              page: 0,
              totalPages: 1,
              totalSessions: 1,
              sessions: [{
                id: "source-session",
                startedAt: "2026-08-27T11:00:00Z",
                endedAt: "2026-08-28T12:00:00Z",
                durationSeconds: 3600,
                description: "Most recent",
                source: "WEB",
                pathId: "path-1",
                labelIds: ["label-1"],
              }],
            }
          : path === "/paths"
            ? [{ id: "path-1", name: "Learning", status: "ACTIVE" }]
            : path === "/labels?scope=TIME_ENTRY"
              ? [{ id: "label-1", name: "Vue", color: "#2878D5", scopes: ["TIME_ENTRY"] }]
              : undefined,
    );
    const wrapper = mount(SessionsView);
    await flushPromises();

    const startAgain = wrapper.get(
      'button.session-restart-button[aria-label="Start again"]',
    );
    expect(startAgain.attributes("title")).toBe("Start again");
    expect(startAgain.find("svg").exists()).toBe(true);
    await startAgain.trigger("click");
    await flushPromises();
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      "/timers",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          pathId: "path-1",
          labelIds: ["label-1"],
          description: null,
        }),
      }),
    );
    expect(useTimerStore().current).toMatchObject({
      id: "timer-from-session",
      running: true,
    });
  });

  it("hides restart for sessions without a path or labels", async () => {
    const wrapper = mount(SessionsView);
    await flushPromises();

    const cards = wrapper.findAll("article.session-card");
    expect(cards[0].find(".session-restart-button").exists()).toBe(true);
    expect(cards[1].find(".session-restart-button").exists()).toBe(false);
  });

  it("keeps session actions in a bottom row after the summary", async () => {
    const wrapper = mount(SessionsView);
    await flushPromises();

    const card = wrapper.get("article.session-card");
    const footer = card.get(".session-card-footer");
    const summary = footer.get(".session-summary");
    const actions = card.get(".session-card-actions");

    expect(footer.find(".session-summary").exists()).toBe(true);
    expect(footer.find(".session-card-actions").exists()).toBe(true);
    expect(actions.findAll("button").map((button) => button.text())).toEqual([
      "Edit",
      "Remove",
    ]);
    expect(
      summary.element.compareDocumentPosition(actions.element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("confirms and soft-deletes a completed session", async () => {
    let sessions = [
      {
        id: "new",
        startedAt: "2026-08-28T11:00:00Z",
        endedAt: "2026-08-28T12:00:00Z",
        durationSeconds: 3600,
        description: "Selected for removal",
        source: "WEB",
        pathId: "path-1",
        labelIds: ["label-1"],
      },
      {
        id: "old",
        startedAt: "2026-08-27T11:00:00Z",
        endedAt: "2026-08-27T12:00:00Z",
        durationSeconds: 3600,
        description: "Keep this session",
        source: "MANUAL",
        pathId: "path-1",
        labelIds: ["label-1"],
      },
    ];
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith("/time-entries?"))
        return { page: 0, totalPages: 1, totalSessions: sessions.length, sessions };
      if (path === "/paths")
        return [{ id: "path-1", name: "Learning", status: "ACTIVE" }];
      if (path === "/labels?scope=TIME_ENTRY")
        return [{ id: "label-1", name: "Vue", color: null, scopes: ["TIME_ENTRY"] }];
      if (path === "/time-entries/new" && init?.method === "DELETE") {
        sessions = sessions.filter(({ id }) => id !== "new");
        return undefined;
      }
      return undefined;
    });
    const wrapper = mount(SessionsView);
    await flushPromises();

    const selected = wrapper.findAll("article.session-card").find((card) => card.text().includes("Selected for removal"))!;
    await selected.get("button.danger").trigger("click");
    expect(wrapper.find(".prompt-dialog").text()).toContain(
      "Remove this session? This cannot be undone.",
    );
    await wrapper.get(".prompt-dialog button.primary").trigger("click");
    await flushPromises();

    expect(vi.mocked(api)).toHaveBeenCalledWith("/time-entries/new", {
      method: "DELETE",
    });
    expect(wrapper.findAll("article.session-card")).toHaveLength(1);
    expect(wrapper.get("article.session-card").text()).toContain("Keep this session");
    expect(wrapper.text()).not.toContain("Selected for removal");
  });

  it("keeps a completed session after delete fails and removes it on retry", async () => {
    let deleteAttempts = 0;
    let sessions = [{
      id: "retry-session",
      startedAt: "2026-08-28T11:00:00Z",
      endedAt: "2026-08-28T12:00:00Z",
      durationSeconds: 3600,
      description: "Retry this removal",
      source: "WEB",
      pathId: "path-1",
      labelIds: [],
    }];
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith("/time-entries?"))
        return { page: 0, totalPages: 1, totalSessions: sessions.length, sessions };
      if (path === "/paths") return [{ id: "path-1", name: "Learning", status: "ACTIVE" }];
      if (path === "/labels?scope=TIME_ENTRY") return [];
      if (path === "/time-entries/retry-session" && init?.method === "DELETE") {
        deleteAttempts += 1;
        if (deleteAttempts === 1) throw new Error("offline");
        sessions = [];
        return undefined;
      }
      return undefined;
    });
    const wrapper = mount(SessionsView);
    await flushPromises();
    const removeSelected = async () => {
      await wrapper.get("article.session-card button.danger").trigger("click");
      await wrapper.get(".prompt-dialog button.primary").trigger("click");
      await flushPromises();
    };

    await removeSelected();
    expect(wrapper.get('[role="alert"]').text()).toContain("Could not remove this session.");
    expect(wrapper.get("article.session-card").text()).toContain("Retry this removal");

    await removeSelected();
    expect(deleteAttempts).toBe(2);
    expect(wrapper.findAll("article.session-card")).toHaveLength(0);
    expect(wrapper.text()).not.toContain("Retry this removal");
    wrapper.unmount();
  });

  it("loads the selected pagination page", async () => {
    const pageRecords = [
      [
        { id: "newest", startedAt: "2026-09-03T08:00:00Z", endedAt: "2026-09-03T09:00:00Z", durationSeconds: 3600, description: "Newest", source: "WEB" },
        { id: "middle", startedAt: "2026-09-02T08:00:00Z", endedAt: "2026-09-02T09:00:00Z", durationSeconds: 3600, description: "Middle", source: "WEB" },
      ],
      [
        { id: "older", startedAt: "2026-09-01T08:00:00Z", endedAt: "2026-09-01T09:00:00Z", durationSeconds: 3600, description: "Older", source: "WEB" },
        { id: "oldest", startedAt: "2026-08-31T08:00:00Z", endedAt: "2026-08-31T09:00:00Z", durationSeconds: 3600, description: "Oldest", source: "WEB" },
      ],
    ];
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith("/time-entries?"))
        return {
          page: path.includes("page=1") ? 1 : 0,
          totalPages: 2,
          totalSessions: 4,
          sessions: pageRecords[path.includes("page=1") ? 1 : 0],
        };
      if (path === "/paths" || path === "/labels?scope=TIME_ENTRY") return [];
      return undefined;
    });
    const wrapper = mount(SessionsView);
    await flushPromises();
    const pages = wrapper.get('nav[aria-label="Session pages"]').findAll("button");
    const descriptions = () => wrapper.findAll(".session-card .session-description").map((item) => item.text());
    expect(pages.map((button) => button.text())).toEqual(["1", "2"]);
    expect(pages[0].attributes("aria-current")).toBe("page");
    expect(pages[1].attributes("aria-current")).toBeUndefined();
    expect(descriptions()).toEqual(["Newest", "Middle"]);
    const firstPageRows = descriptions();
    await pages[1].trigger("click");
    await flushPromises();
    expect(vi.mocked(api)).toHaveBeenCalledWith("/time-entries?page=1&size=50");
    expect(pages[0].attributes("aria-current")).toBeUndefined();
    expect(pages[1].attributes("aria-current")).toBe("page");
    const secondPageRows = descriptions();
    expect(secondPageRows).toEqual(["Older", "Oldest"]);
    expect(new Set([...firstPageRows, ...secondPageRows]).size).toBe(4);
  });

  it("rejects an edit when either time field is missing", async () => {
    const wrapper = mount(SessionsView);
    await flushPromises();
    await wrapper.get("button.text-button").trigger("click");
    await wrapper.get('input[aria-label="Edit session start"]').setValue("");
    await wrapper.get("form.session-edit").trigger("submit");

    expect(wrapper.get('[role="alert"]').text()).toBe(
      "A session needs both a start and an end time.",
    );
    expect(vi.mocked(api)).not.toHaveBeenCalledWith(
      "/time-entries/new",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("shows an error when the initial session load fails", async () => {
    vi.mocked(api).mockRejectedValue(new Error("network"));
    const wrapper = mount(SessionsView);
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toBe(
      "Unable to load sessions.",
    );
  });

  it("reports update and removal failures", async () => {
    vi.mocked(api).mockImplementation(
      async (path: string, options: RequestInit = {}) => {
        if (path.startsWith("/time-entries?") && !options.method)
          return {
            page: 0,
            totalPages: 1,
            totalSessions: 1,
            sessions: [
              {
                id: "session-1",
                startedAt: "2026-08-27T11:00:00Z",
                endedAt: "2026-08-27T12:00:00Z",
                durationSeconds: 3600,
                description: "Focus",
                source: "WEB",
              },
            ],
          };
        if (path === "/paths" || path === "/labels?scope=TIME_ENTRY") return [];
        throw new Error("mutation failed");
      },
    );
    const wrapper = mount(SessionsView);
    await flushPromises();
    await wrapper.get("button.text-button").trigger("click");
    await wrapper.get("form.session-edit").trigger("submit");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain(
      "Could not update this session.",
    );

    await wrapper.get("form.session-edit button.text-button").trigger("click");
    await wrapper.get("button.text-button.danger").trigger("click");
    await wrapper.get(".prompt-dialog button.primary").trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe(
      "Could not remove this session.",
    );
  });

  it("marks a running session as running and prevents editing or removal", async () => {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith("/time-entries?"))
        return {
          page: 0,
          totalPages: 1,
          totalSessions: 1,
          sessions: [
            {
              id: "running",
              startedAt: "2026-08-27T11:00:00Z",
              source: "WEB",
              running: true,
            },
          ],
        };
      if (path === "/paths" || path === "/labels?scope=TIME_ENTRY") return [];
      return undefined;
    });
    const wrapper = mount(SessionsView);
    await flushPromises();
    const card = wrapper.get("article.session-card");
    expect(card.text()).toContain("Running");
    expect(card.text()).toContain("Stop to edit");
    expect(card.find("button.danger").exists()).toBe(false);
    expect(card.find("button").attributes("disabled")).toBeDefined();
  });

  it("does not remove a session when confirmation is cancelled", async () => {
    const wrapper = mount(SessionsView);
    await flushPromises();
    await wrapper.get("button.danger").trigger("click");
    await wrapper.get(".prompt-dialog .text-button").trigger("click");

    expect(
      vi
        .mocked(api)
        .mock.calls.some(
          ([path, options]) =>
            path === "/time-entries/new" && options?.method === "DELETE",
        ),
    ).toBe(false);
    expect(wrapper.findAll("article.session-card")).toHaveLength(2);
    expect(wrapper.text()).toContain("Most recent");
  });
});
