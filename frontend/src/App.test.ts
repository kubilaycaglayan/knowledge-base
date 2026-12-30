import { flushPromises, mount } from "@vue/test-utils";
import App from "./App.vue";
import { routeLocationKey, routerKey } from "vue-router";
import { createPinia, setActivePinia } from "pinia";

const stubs = {
  VDialog: {
    props: ["modelValue"],
    template: '<div v-if="modelValue"><slot /></div>',
  },
  VCard: { template: '<section v-bind="$attrs"><slot /></section>' },
  VCardTitle: { template: "<h2 v-bind=\"$attrs\"><slot /></h2>" },
  VCardText: { template: "<p v-bind=\"$attrs\"><slot /></p>" },
  VCardActions: { template: "<div><slot /></div>" },
  VSpacer: { template: "<span />" },
  VBtn: {
    emits: ["click"],
    template: '<button type="button" @click="$emit(\'click\')"><slot /></button>',
  },
  RouterLink: { props: ["to"], template: '<a :href="to"><slot /></a>' },
  RouterView: { template: "<div data-test=router-view />" },
  FloatingTimeTracker: { template: "<aside data-test= floating-tracker />" },
  AppSnackbar: { template: "<div data-test=app-snackbar />" },
  LandingView: {
    props: ["initialSignInOpen"],
    emits: ["authenticated"],
    template:
      '<div class="landing-stub" data-test="landing" :data-sign-in-open="String(Boolean(initialSignInOpen))"><a class="dashboard-skip" href="#main-content">Skip to content</a><main id="main-content" tabindex="-1"><button data-test="authenticate" @click="$emit(\'authenticated\')">Authenticate</button></main></div>',
  },
};

describe("App", () => {
  const nativeWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    globalThis.WebSocket = undefined as unknown as typeof WebSocket;
    setActivePinia(createPinia());
  });

  afterEach(() => {
    globalThis.WebSocket = nativeWebSocket;
  });

  it("shows the landing page before a token exists", async () => {
    const wrapper = mount(App, { global: { stubs } });
    await Promise.resolve();

    expect(wrapper.find('[data-test="landing"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="landing"]').attributes("data-sign-in-open")).toBe("false");
    expect(wrapper.find('[data-test="floating-tracker"]').exists()).toBe(false);
    expect(wrapper.find("nav").exists()).toBe(false);
    expect(wrapper.find(".settings-link").exists()).toBe(false);
    expect(document.title).toBe("Knowledge Base");
  });

  it("auto-opens sign-in on protected routes, redirects, and expired sessions", () => {
    const deepLink = mount(App, {
      global: {
        stubs,
        provide: { [routeLocationKey as symbol]: { path: "/reports", query: {} } },
      },
    });
    expect(deepLink.get('[data-test="landing"]').attributes("data-sign-in-open")).toBe("true");
    deepLink.unmount();

    const redirect = mount(App, {
      global: {
        stubs,
        provide: { [routeLocationKey as symbol]: { path: "/", query: { redirect: "/settings" } } },
      },
    });
    expect(redirect.get('[data-test="landing"]').attributes("data-sign-in-open")).toBe("true");
    redirect.unmount();

    sessionStorage.setItem("know_expired_session_notice", "1");
    const expired = mount(App, {
      global: {
        stubs,
        provide: { [routeLocationKey as symbol]: { path: "/", query: {} } },
      },
    });
    expect(expired.get('[data-test="landing"]').attributes("data-sign-in-open")).toBe("true");
    expired.unmount();
  });

  it("shows the authenticated navigation and signs out", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    localStorage.setItem("know_token", "token");
    const wrapper = mount(App, {
      global: {
        stubs,
        provide: {
          [routeLocationKey as symbol]: { path: "/paths", query: {} },
        },
      },
    });

    expect(
      wrapper
        .get("nav")
        .findAll("a")
        .map((link) => link.text()),
    ).toEqual([
      "Board",
      "Logs",
      "Notes",
      "Calendar",
      "Reports",
      "Paths",
      "Labels",
    ]);
    expect(wrapper.get(".settings-link").attributes("aria-label")).toBe(
      "Settings",
    );
    expect(wrapper.find(".theme-toggle").exists()).toBe(false);
    expect(wrapper.find('[data-test="floating-tracker"]').exists()).toBe(true);

    await wrapper.get("button.ghost").trigger("click");

    expect(localStorage.getItem("know_token")).toBe("token");
    expect(wrapper.get('[role="alertdialog"]').text()).toContain("Sign out?");
    await wrapper.get('[role="alertdialog"] button:last-child').trigger("click");
    await flushPromises();

    expect(localStorage.getItem("know_token")).toBeNull();
    expect(wrapper.find("nav").exists()).toBe(false);
    expect(wrapper.find('[data-test="landing"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="landing"]').attributes("data-sign-in-open")).toBe("false");
    fetchSpy.mockRestore();
  });

  it("keeps the session when sign-out confirmation is cancelled", async () => {
    localStorage.setItem("know_token", "token");
    const wrapper = mount(App, { global: { stubs } });

    await wrapper.get("button.ghost").trigger("click");
    await wrapper.get('[role="alertdialog"] button').trigger("click");

    expect(localStorage.getItem("know_token")).toBe("token");
    expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false);
    expect(wrapper.find("nav").exists()).toBe(true);
  });

  it("ends the separate OAuth browser session when signing out", async () => {
    localStorage.setItem("know_token", "token");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    const wrapper = mount(App, { global: { stubs } });

    await wrapper.get("button.ghost").trigger("click");
    await wrapper.get('[role="alertdialog"] button:last-child').trigger("click");

    expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining("/openai-connections/browser-session"), expect.objectContaining({ method: "DELETE" }));
    fetchSpy.mockRestore();
  });

  it("keeps the web login and offers retry if ending the OAuth session fails", async () => {
    localStorage.setItem("know_token", "token");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).includes("/openai-connections/browser-session")) throw new Error("offline");
      return new Response(null, { status: 204 });
    });
    const wrapper = mount(App, { global: { stubs } });
    await wrapper.get("button.ghost").trigger("click");
    await wrapper.get('[role="alertdialog"] button:last-child').trigger("click");
    await flushPromises();
    expect(localStorage.getItem("know_token")).toBe("token");
    expect(wrapper.get('[role="alertdialog"] [role="alert"]').text()).toContain("try again");
    fetchSpy.mockRestore();
  });

  it("puts the product name first in the browser title", async () => {
    localStorage.setItem("know_token", "token");
    mount(App, {
      global: {
        stubs,
        provide: {
          [routeLocationKey as symbol]: { path: "/sessions", query: {} },
        },
      },
    });
    await Promise.resolve();
    expect(document.title).toBe("Knowledge Base · Sessions");
  });

  it("uses the not-found page identity in the browser title", async () => {
    localStorage.setItem("know_token", "token");
    mount(App, {
      global: {
        stubs,
        provide: {
          [routeLocationKey as symbol]: {
            path: "/unknown-route",
            name: "not-found",
            query: {},
          },
        },
      },
    });
    await Promise.resolve();
    expect(document.title).toBe("Knowledge Base · Page not found");
  });

  it("switches to the authenticated shell after login", async () => {
    const wrapper = mount(App, { global: { stubs } });

    localStorage.setItem("know_token", "new-token");
    await wrapper.get('[data-test="authenticate"]').trigger("click");

    expect(wrapper.find("nav").exists()).toBe(true);
    expect(wrapper.find("button.ghost").text()).toBe("Sign out");
  });

  it("redirects sign-in to Sessions at the root by default", async () => {
    const replace = vi.fn();
    const wrapper = mount(App, {
      global: {
        stubs,
        provide: { [routerKey as symbol]: { replace } },
      },
    });

    await wrapper.get('[data-test="authenticate"]').trigger("click");

    expect(replace).toHaveBeenCalledWith("/");
  });

  it("honors a safe internal redirect after sign-in", async () => {
    const replace = vi.fn();
    const wrapper = mount(App, {
      global: {
        stubs,
        provide: {
          [routeLocationKey as symbol]: {
            path: "/auth",
            query: { redirect: "/settings" },
          },
          [routerKey as symbol]: { replace },
        },
      },
    });

    await wrapper.get('[data-test="authenticate"]').trigger("click");

    expect(replace).toHaveBeenCalledWith("/settings");
  });

  it("ignores external redirect values", async () => {
    const replace = vi.fn();
    const wrapper = mount(App, {
      global: {
        stubs,
        provide: {
          [routeLocationKey as symbol]: {
            path: "/auth",
            query: { redirect: "https://evil.example" },
          },
          [routerKey as symbol]: { replace },
        },
      },
    });

    await wrapper.get('[data-test="authenticate"]').trigger("click");

    expect(replace).toHaveBeenCalledWith("/");
  });

  it("shares the workspace appearance and skip link across every page and authentication", async () => {
    const { reactive } = await import("vue");
    const route = reactive({ path: "/" });
    localStorage.setItem("know_token", "token");
    const wrapper = mount(App, { global: { stubs, mocks: { $route: route } } });

    expect(wrapper.classes()).toContain("dashboard-shell");
    expect(wrapper.get(".dashboard-skip").attributes("href")).toBe(
      "#main-content",
    );
    expect(wrapper.get("#main-content").attributes("tabindex")).toBe("-1");

    for (const path of [
      "/paths",
      "/sessions",
      "/notes",
      "/reports",
      "/timeline",
      "/calendar",
      "/imports",
    ]) {
      route.path = path;
      await wrapper.vm.$nextTick();
      expect(wrapper.classes()).toContain("dashboard-shell");
      expect(wrapper.find(".dashboard-skip").exists()).toBe(true);
      expect(wrapper.get("main").attributes("tabindex")).toBe("-1");
    }

    route.path = "/";
    await wrapper.vm.$nextTick();
    await wrapper.get("button.ghost").trigger("click");
    expect(wrapper.classes()).toContain("dashboard-shell");
    expect(wrapper.find(".dashboard-skip").exists()).toBe(true);
    wrapper.unmount();
  });

  it("does not mount the floating tracker on the sessions route", async () => {
    const { reactive } = await import("vue");
    const route = reactive({ path: "/paths", query: {} });
    localStorage.setItem("know_token", "token");
    const wrapper = mount(App, {
      global: { stubs, provide: { [routeLocationKey as symbol]: route } },
    });
    const tracker = wrapper.find('[data-test="floating-tracker"]');

    expect(tracker.exists()).toBe(true);
    expect(tracker.attributes("style") || "").not.toContain("display: none");

    route.path = "/";
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="floating-tracker"]').exists()).toBe(false);

    route.path = "/sessions";
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="floating-tracker"]').exists()).toBe(false);

    route.path = "/calendar";
    await wrapper.vm.$nextTick();
    const restoredTracker = wrapper.find('[data-test="floating-tracker"]');
    expect(restoredTracker.exists()).toBe(true);
    expect(restoredTracker.attributes("style") || "").not.toContain(
      "display: none",
    );
    expect(restoredTracker.element).not.toBe(tracker.element);
    wrapper.unmount();
  });

  it("hides the floating tracker while the mobile note editor has focus", async () => {
    const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
    const originalWebSocket = globalThis.WebSocket;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({ matches: true }),
    });
    globalThis.WebSocket = undefined as unknown as typeof WebSocket;
    localStorage.setItem("know_token", "token");
    const route = { path: "/notes/note-1", query: {} };
    const editorStubs = {
      ...stubs,
      RouterView: {
        template:
          '<div data-test="router-view"><div class="rich-editor" contenteditable="true" tabindex="0"></div></div>',
      },
    };
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: editorStubs, provide: { [routeLocationKey as symbol]: route } },
    });

    const seenFocus = vi.fn();
    document.addEventListener("focusin", seenFocus);
    wrapper.get(".rich-editor").element.dispatchEvent(
      new window.Event("focusin", { bubbles: true }),
    );
    expect(seenFocus).toHaveBeenCalled();
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-test="floating-tracker"]').exists()).toBe(false);
    document.removeEventListener("focusin", seenFocus);
    wrapper.unmount();
    if (originalMatchMedia) {
      Object.defineProperty(window, "matchMedia", originalMatchMedia);
    } else {
      Reflect.deleteProperty(window, "matchMedia");
    }
    globalThis.WebSocket = originalWebSocket;
  });

  it("does not flash the floating tracker while the root route redirects to sessions", () => {
    const route = { path: "/", query: {} };
    localStorage.setItem("know_token", "token");
    const wrapper = mount(App, {
      global: { stubs, provide: { [routeLocationKey as symbol]: route } },
    });

    expect(wrapper.find('[data-test="floating-tracker"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
