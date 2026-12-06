// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Ticket } from "../types";
import { Tags } from "./Ticket";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** jsdom has no layout: give every chip's text a width, and room for part of it. */
function widths(text: number, room: number) {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("chip-text") ? text : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("chip-text") ? room : 0;
  });
}

function tags(names: string[]) {
  render(<Tags ticket={{ tags: names } as Ticket} editable onChange={() => {}} />);
}

describe("Tags", () => {
  it("offers to show two cut tags in full", () => {
    widths(120, 69);
    tags(["bank-integration", "customer-escalation"]);
    const toggle = screen.getByRole("button", { name: "Show tags" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".tags-open")).not.toBeNull();
    expect(document.querySelector(".tags-first")).toBeNull();
    expect([...document.querySelectorAll(".chip-text")].map((t) => t.textContent)).toEqual(["bank-integration", "customer-escalation"]);
  });

  it("offers no toggle when two tags show whole", () => {
    widths(50, 50);
    tags(["bank", "vip"]);
    expect(screen.queryByRole("button", { name: /Show tags|more/ })).toBeNull();
    expect(screen.getByRole("button", { name: "+ Add tag" })).toBeTruthy();
  });

  it("folds a third tag behind +N more, cut or not", () => {
    widths(50, 50);
    tags(["bank", "invoices", "vip"]);
    fireEvent.click(screen.getByRole("button", { name: "+1 more" }));
    expect([...document.querySelectorAll(".chip-text")].map((t) => t.textContent)).toEqual(["bank", "invoices", "vip"]);
    expect(screen.getByRole("button", { name: "Fewer" }).getAttribute("aria-expanded")).toBe("true");
  });
});
