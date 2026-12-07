import { mount } from "@vue/test-utils";
import SessionDescription from "./SessionDescription.vue";

describe("SessionDescription", () => {
  it("links HTTP and HTTPS URLs while preserving surrounding text and punctuation", () => {
    const wrapper = mount(SessionDescription, {
      props: {
        description:
          "Read https://example.com/guide?topic=vue, then visit http://example.org!",
      },
    });

    const links = wrapper.findAll("a");
    expect(links.map((link) => link.text())).toEqual([
      "https://example.com/guide?topic=vue",
      "http://example.org",
    ]);
    expect(links.map((link) => link.attributes("href"))).toEqual([
      "https://example.com/guide?topic=vue",
      "http://example.org",
    ]);
    expect(links[0].attributes("target")).toBe("_blank");
    expect(links[0].attributes("rel")).toBe("noopener noreferrer");
    expect(wrapper.element.textContent).toBe(
      "Read https://example.com/guide?topic=vue, then visit http://example.org!",
    );
  });

  it("does not turn non-HTTP text into a link", () => {
    const wrapper = mount(SessionDescription, {
      props: { description: "javascript:alert(1) www.example.com" },
    });
    expect(wrapper.find("a").exists()).toBe(false);
    expect(wrapper.text()).toBe("javascript:alert(1) www.example.com");
  });
});
