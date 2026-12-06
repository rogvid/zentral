// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { canChangeStatus, StatusDialog } from "./StatusDialog";

beforeAll(() => {
  // jsdom has <dialog> but not its modal methods.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(cleanup);

function open(initial: "resolved" | null, onSave = vi.fn(() => Promise.resolve())) {
  const onClose = vi.fn();
  render(<StatusDialog title="Change status" current="open" initial={initial} onSave={onSave} onClose={onClose} />);
  return { onSave, onClose };
}

describe("StatusDialog", () => {
  it("refuses to resolve without a comment", () => {
    const { onSave, onClose } = open("resolved");
    const comment = screen.getByLabelText("Comment");
    expect(document.activeElement).toBe(comment);

    fireEvent.click(screen.getByRole("button", { name: "Resolve ticket" }));
    fireEvent.change(comment, { target: { value: "   \n " } });
    fireEvent.click(screen.getByRole("button", { name: "Resolve ticket" }));

    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Write a comment: say why the status changes.");
    expect(comment.getAttribute("aria-invalid")).toBe("true");
    expect(comment.getAttribute("aria-describedby")).toContain(screen.getByRole("alert").id);
  });

  it("saves the status with the comment, trimmed", async () => {
    const { onSave, onClose } = open("resolved");
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "  Replaced the VPN profile.\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Resolve ticket" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith("resolved", "Replaced the VPN profile.");
  });

  it("offers every other status, and asks for one when none is chosen", async () => {
    const { onSave, onClose } = open(null);
    const choices = screen.getAllByRole("radio").map((r) => (r as HTMLInputElement).value);
    expect(choices).toEqual(["new", "pending", "resolved", "closed"]);

    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Waiting for the token." } });
    fireEvent.click(screen.getByRole("button", { name: "Change status" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Choose the new status.");

    fireEvent.click(screen.getByRole("radio", { name: /Pending/ }));
    fireEvent.keyDown(screen.getByLabelText("Comment"), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith("pending", "Waiting for the token.");
  });

  it("keeps the dialog and the comment when the server refuses", async () => {
    const { onClose } = open("resolved", vi.fn(() => Promise.reject(new Error("select the system first"))));
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Done." } });
    fireEvent.click(screen.getByRole("button", { name: "Resolve ticket" }));
    expect(await screen.findByText("select the system first")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Comment") as HTMLTextAreaElement).value).toBe("Done.");
  });
});

describe("canChangeStatus", () => {
  const agent = (permission: string) => ["ticket:update", "ticket:note"].includes(permission);
  const live = { merged_into_id: null, scrubbed: false };

  it("offers a change to someone who may update and note", () => {
    expect(canChangeStatus(live, agent)).toBe(true);
  });

  it("offers none where the server would refuse the comment", () => {
    expect(canChangeStatus({ ...live, scrubbed: true }, agent)).toBe(false);
    expect(canChangeStatus({ ...live, merged_into_id: 4 }, agent)).toBe(false);
    expect(canChangeStatus(live, (p) => p === "ticket:update")).toBe(false);
    expect(canChangeStatus(live, () => false)).toBe(false);
  });
});
