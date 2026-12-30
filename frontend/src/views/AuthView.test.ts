import { flushPromises, mount } from "@vue/test-utils";
import AuthView from "./AuthView.vue";
import { api } from "../lib/api";
import { createPinia, setActivePinia } from "pinia";
import { applyTheme } from "../lib/theme";

vi.mock("../lib/api", () => ({
  api: vi.fn(),
  EXPIRED_SESSION_NOTICE_KEY: "know_expired_session_notice",
}));

type GoogleTestWindow = Window &
  typeof globalThis & {
    google?: {
      accounts: {
        id: {
          initialize: ReturnType<typeof vi.fn>;
          renderButton: ReturnType<typeof vi.fn>;
        };
      };
    };
  };

const testWindow = window as GoogleTestWindow;

describe("AuthView", () => {
  beforeEach(() => setActivePinia(createPinia()));
  beforeEach(() => {
    applyTheme("light");
    localStorage.clear();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    delete testWindow.google;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete testWindow.google;
  });

  it("registers, persists the token, and emits authentication", async () => {
    vi.mocked(api).mockResolvedValue({ token: "test-token" });
    const wrapper = mount(AuthView);

    await wrapper.find(".text-button").trigger("click");
    await wrapper.get('input[type="email"]').setValue("learner@example.com");
    await wrapper.get('input[type="password"]').setValue("a-secure-password");
    await wrapper
      .get('input[name="passwordConfirmation"]')
      .setValue("a-secure-password");
    await wrapper.get("form").trigger("submit");

    expect(api).toHaveBeenCalledWith(
      "/auth/register",
      expect.objectContaining({ method: "POST" }),
    );
    expect(localStorage.getItem("know_token")).toBe("test-token");
    expect(wrapper.emitted("authenticated")).toHaveLength(1);
  });

  it("shows an actionable error when authentication fails", async () => {
    vi.mocked(api).mockRejectedValue(new Error("bad credentials"));
    const wrapper = mount(AuthView);

    await wrapper.get('input[type="email"]').setValue("learner@example.com");
    await wrapper.get('input[type="password"]').setValue("a-secure-password");
    await wrapper.get("form").trigger("submit");

    expect(wrapper.get('[role="alert"]').text()).toContain("valid email");
    expect(wrapper.emitted("authenticated")).toBeUndefined();
    expect(wrapper.get(".auth-retry").text()).toBe("Try again");
  });

  it("keeps the submit label, shows busy state, and ignores duplicate submits", async () => {
    let resolve: (value: { token: string }) => void = () => {};
    vi.mocked(api).mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const wrapper = mount(AuthView);
    await wrapper.get('input[type="email"]').setValue("learner@example.com");
    await wrapper.get('input[name="password"]').setValue("a-secure-password");
    const form = wrapper.get("form");
    await form.trigger("submit");
    await form.trigger("submit");

    expect(api).toHaveBeenCalledTimes(1);
    expect(wrapper.get("button.primary").attributes("disabled")).toBeDefined();
    expect(wrapper.get("button.primary").text()).toContain("Sign in");
    resolve({ token: "test-token" });
    await flushPromises();
    expect(
      wrapper.get("button.primary").attributes("disabled"),
    ).toBeUndefined();
  });

  it("requires matching confirmation when creating an account", async () => {
    const wrapper = mount(AuthView);
    await wrapper.get(".text-button").trigger("click");
    await wrapper.get('input[type="email"]').setValue("learner@example.com");
    await wrapper.get('input[name="password"]').setValue("a-secure-password");
    await wrapper
      .get('input[name="passwordConfirmation"]')
      .setValue("different-password");
    await wrapper.get("form").trigger("submit");

    expect(wrapper.get(".field-error").text()).toBe("Passwords do not match.");
    expect(api).not.toHaveBeenCalled();
  });

  it("toggles password visibility without losing the value", async () => {
    const wrapper = mount(AuthView);
    const password = wrapper.get('input[name="password"]');
    await password.setValue("a-secure-password");
    const visibility = wrapper.get('button[aria-label="Show password"]');
    await visibility.trigger("click");

    expect(wrapper.get('input[name="password"]').attributes("type")).toBe(
      "text",
    );
    expect(
      (wrapper.get('input[name="password"]').element as HTMLInputElement).value,
    ).toBe("a-secure-password");
    expect(wrapper.find('button[aria-label="Hide password"]').exists()).toBe(
      true,
    );
  });

  it("toggles cleanly between sign-in and registration modes", async () => {
    const wrapper = mount(AuthView);
    expect(wrapper.get("h1").text()).toBe("Sign in");
    await wrapper.get("button.text-button").trigger("click");
    expect(wrapper.get("h1").text()).toBe("Create account");
    expect(wrapper.get("button.primary").text()).toContain("Create account");
    await wrapper.get("button.text-button").trigger("click");
    expect(wrapper.get("h1").text()).toBe("Sign in");
    expect(wrapper.get("button.primary").text()).toContain("Sign in");
  });

  it("posts Google credentials to the backend verifier", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "google-client-id");
    vi.mocked(api).mockResolvedValue({ token: "google-token" });
    let callback: ((response: { credential: string }) => void) | undefined;
    testWindow.google = {
      accounts: {
        id: {
          initialize: vi.fn((options) => {
            callback = options.callback;
          }),
          renderButton: vi.fn(),
        },
      },
    };

    const wrapper = mount(AuthView);
    callback?.({ credential: "signed-google-id-token" });
    await flushPromises();

    expect(testWindow.google?.accounts.id.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ client_id: "google-client-id" }),
    );
    expect(testWindow.google?.accounts.id.renderButton).toHaveBeenCalled();
    expect(api).toHaveBeenCalledWith(
      "/auth/google",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ idToken: "signed-google-id-token" }),
      }),
    );
    expect(localStorage.getItem("know_token")).toBe("google-token");
    expect(wrapper.emitted("authenticated")).toHaveLength(1);
  });

  it("renders Google sign-in when the GIS script loads after the view", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "google-client-id");
    const renderButton = vi.fn();
    testWindow.google = undefined;
    const script = document.createElement("script");
    script.id = "google-gsi-client";
    document.body.appendChild(script);

    const wrapper = mount(AuthView);
    testWindow.google = {
      accounts: {
        id: {
          initialize: vi.fn(),
          renderButton,
        },
      },
    };
    script.dispatchEvent(new Event("load"));
    await wrapper.vm.$nextTick();

    expect(renderButton).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ width: 320 }),
    );
    wrapper.unmount();
    script.remove();
  });

  it("adapts configured Google sign-in to the theme and available width", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "google-client-id");
    const renderButton = vi.fn();
    const initialize = vi.fn();
    testWindow.google = { accounts: { id: { initialize, renderButton } } };
    const wrapper = mount(AuthView);
    const host = wrapper.get('[aria-label="Continue with Google"]').element;
    Object.defineProperty(host, "clientWidth", {
      configurable: true,
      value: 254,
    });
    applyTheme("dark");
    await wrapper.vm.$nextTick();
    expect(renderButton).toHaveBeenLastCalledWith(
      host,
      expect.objectContaining({ theme: "filled_black", width: 254 }),
    );
    applyTheme("light");
    await wrapper.vm.$nextTick();
    expect(renderButton).toHaveBeenLastCalledWith(
      host,
      expect.objectContaining({ theme: "outline", width: 254 }),
    );
    expect(initialize).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("shows a recoverable error when Google verification fails", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "google-client-id");
    vi.mocked(api).mockRejectedValue(new Error("verification failed"));
    let callback: ((response: { credential: string }) => void) | undefined;
    testWindow.google = {
      accounts: {
        id: {
          initialize: vi.fn((options) => {
            callback = options.callback;
          }),
          renderButton: vi.fn(),
        },
      },
    };
    const wrapper = mount(AuthView);
    callback?.({ credential: "bad-google-id-token" });
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toBe(
      "Google sign-in could not be completed. Try again.",
    );
    expect(wrapper.emitted("authenticated")).toBeUndefined();
  });

  it("renders modal heading, close button, and full-width Google sign-in across modal reopens", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "google-client-id");
    vi.mocked(api).mockResolvedValue({ token: "modal-google-token" });
    let callback: ((response: { credential: string }) => void) | undefined;
    const initialize = vi.fn((options) => {
      callback = options.callback;
    });
    const renderButton = vi.fn();
    testWindow.google = { accounts: { id: { initialize, renderButton } } };

    const first = mount(AuthView, { props: { modal: true } });
    expect(first.get("h2").text()).toBe("Sign in to Knowledge Base");
    expect(first.find("h1").exists()).toBe(false);
    expect(renderButton).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ width: 354 }),
    );
    await first.get('button[aria-label="Close dialog"]').trigger("click");
    expect(first.emitted("close")).toHaveLength(1);
    first.unmount();

    const second = mount(AuthView, { props: { modal: true } });
    expect(initialize).toHaveBeenCalledTimes(1);
    callback?.({ credential: "reopened-modal-token" });
    await flushPromises();
    expect(second.emitted("authenticated")).toHaveLength(1);
    second.unmount();
  });

  it("trims email, focuses confirmation on mismatch, clears stale errors on edit or mode toggle, and keeps buttons outside labels", async () => {
    vi.mocked(api).mockResolvedValue({ token: "trimmed-token" });
    const wrapper = mount(AuthView, {
      props: { modal: true },
      attachTo: document.body,
    });

    expect(wrapper.find("label button").exists()).toBe(false);
    await wrapper.get(".text-button").trigger("click");
    await wrapper
      .get('input[type="email"]')
      .setValue("  learner@example.com  ");
    await wrapper.get('input[name="password"]').setValue("a-secure-password");
    await wrapper
      .get('input[name="passwordConfirmation"]')
      .setValue("different-password");
    await wrapper.get("form").trigger("submit");

    expect(wrapper.get(".field-error").text()).toBe("Passwords do not match.");
    expect(document.activeElement).toBe(
      wrapper.get('input[name="passwordConfirmation"]').element,
    );

    await wrapper.get(".text-button").trigger("click");
    await wrapper.get(".text-button").trigger("click");
    expect(wrapper.find(".field-error").exists()).toBe(false);

    await wrapper
      .get('input[name="passwordConfirmation"]')
      .setValue("a-secure-password");
    await wrapper.get("form").trigger("submit");
    expect(api).toHaveBeenCalledWith(
      "/auth/register",
      expect.objectContaining({
        body: JSON.stringify({
          email: "learner@example.com",
          password: "a-secure-password",
        }),
      }),
    );
    wrapper.unmount();
  });

  it("overlays GIS fallback and iframe children in one grid cell and hides fallback text", () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "google-client-id");
    testWindow.google = {
      accounts: {
        id: {
          initialize: vi.fn(),
          renderButton: vi.fn((host: HTMLElement) => {
            host.innerHTML =
              '<div style="position: relative;"><div><div role="button"><span>Sign in with Google</span></div></div><iframe></iframe></div>';
          }),
        },
      },
    };
    const wrapper = mount(AuthView, {
      props: { modal: true },
      attachTo: document.body,
    });
    const host = wrapper.get(".google-button-host").element as HTMLElement;
    const gisWrapper = host.firstElementChild as HTMLElement;
    const fallback = gisWrapper.children[0] as HTMLElement;
    const fallbackLabel = fallback.querySelector("span") as HTMLElement;
    const iframe = gisWrapper.children[1] as HTMLElement;

    expect(getComputedStyle(host).minHeight).toBe("44px");
    expect(getComputedStyle(gisWrapper).display).toBe("grid");
    expect(getComputedStyle(fallback).gridArea).toBe("1 / 1");
    expect(getComputedStyle(iframe).gridArea).toBe("1 / 1");
    expect(getComputedStyle(fallbackLabel).opacity).toBe("0");
    wrapper.unmount();
  });
});
