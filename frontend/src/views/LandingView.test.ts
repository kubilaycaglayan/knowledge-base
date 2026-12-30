import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { routeLocationKey, routerKey } from "vue-router";
import LandingView from "./LandingView.vue";
import { applyTheme, theme } from "../lib/theme";

describe("LandingView", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    sessionStorage.clear();
    applyTheme("light");
  });

  it("renders the landing page with the sign-in modal closed by default", () => {
    const wrapper = mount(LandingView);

    expect(wrapper.get("header .brand").text()).toBe("knowledgebase");
    expect(wrapper.get("h1").text()).toContain("Personal Knowledge Base");
    expect(wrapper.get("h1").text()).toContain("Any AI");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.get(".landing-page").attributes("inert")).toBeUndefined();
    wrapper.unmount();
  });

  it("opens and closes the sign-in modal from the header and footer buttons", async () => {
    const wrapper = mount(LandingView, { attachTo: document.body });

    await wrapper.get("header button.btn-secondary").trigger("click");
    expect(wrapper.get('[role="dialog"]').text()).toContain(
      "Sign in to Knowledge Base",
    );
    expect(wrapper.get(".landing-page").attributes("inert")).toBeDefined();

    await wrapper
      .get('button[aria-label="Close dialog"]')
      .trigger("click");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.get(".landing-page").attributes("inert")).toBeUndefined();

    await wrapper.get("footer button.btn-secondary").trigger("click");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);

    wrapper.unmount();
  });

  it("auto-opens the sign-in modal when requested for deep links or expired sessions", async () => {
    const wrapper = mount(LandingView, {
      props: { initialSignInOpen: true },
    });

    expect(wrapper.get('[role="dialog"]').text()).toContain(
      "Sign in to Knowledge Base",
    );
    wrapper.unmount();
  });

  it("flips light and dark themes immediately and opens the themed chart in the lightbox", async () => {
    const wrapper = mount(LandingView, { attachTo: document.body });

    expect(wrapper.classes()).not.toContain("is-dark");
    await wrapper.get("button.theme-toggle").trigger("click");
    expect(theme.value).toBe("dark");
    expect(wrapper.classes()).toContain("is-dark");
    expect(localStorage.getItem("knowledge-base-theme")).toBe("dark");

    await wrapper
      .get('button[aria-label="Enlarge project progression chart"]')
      .trigger("click");
    const lightbox = wrapper.get('[role="dialog"][aria-label="Enlarged preview"]');
    expect(lightbox.get("img").attributes("src")).toContain("dark");
    expect(lightbox.get("img").attributes("width")).toBe("3360");
    expect(lightbox.get("img").attributes("height")).toBe("1580");

    await wrapper
      .get('button[aria-label="Close enlarged preview"]')
      .trigger("click");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);

    await wrapper.get("button.theme-toggle").trigger("click");
    expect(theme.value).toBe("light");
    expect(wrapper.classes()).not.toContain("is-dark");
    wrapper.unmount();
  });

  it("closes an auto-opened modal when initialSignInOpen resets and returns to / on brand click", async () => {
    const push = vi.fn();
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const wrapper = mount(LandingView, {
      props: { initialSignInOpen: true },
      global: {
        provide: {
          [routeLocationKey as symbol]: { path: "/reports", hash: "" },
          [routerKey as symbol]: { push },
        },
      },
    });

    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    await wrapper.setProps({ initialSignInOpen: false });
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);

    await wrapper.get("header a.brand").trigger("click");
    expect(push).toHaveBeenCalledWith("/");
    expect(scrollTo).toHaveBeenCalled();

    scrollTo.mockRestore();
    wrapper.unmount();
  });

  it("locks scroll on documentElement without double-padding or touching body overflow", async () => {
    const wrapper = mount(LandingView, { attachTo: document.body });

    await wrapper.get("header button.btn-secondary").trigger("click");
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(document.documentElement.style.paddingRight).toBe("");
    expect(document.body.style.overflow).toBe("");
    expect(document.body.style.paddingRight).toBe("");

    await wrapper.get('button[aria-label="Close dialog"]').trigger("click");
    expect(document.documentElement.style.overflow).toBe("");
    expect(document.documentElement.style.paddingRight).toBe("");
    wrapper.unmount();
  });
});
