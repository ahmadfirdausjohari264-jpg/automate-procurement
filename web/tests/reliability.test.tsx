// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Login from "../src/components/Login";
import ThemeSwitcher, { useTheme } from "../src/components/ThemeSwitcher";
import GenerateEmailView from "../src/components/GenerateEmailView";
import type { Job } from "../src/types";
import { register, saveEmailDraft } from "../src/api";
import { useDraftLeaveWarning } from "../src/useDraftLeaveWarning";

vi.mock("../src/api", () => ({
  login: vi.fn(),
  register: vi.fn(),
  listSuppliers: vi.fn().mockResolvedValue([]),
  saveEmailDraft: vi.fn(),
}));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  });
});
afterEach(cleanup);

describe("sign-in", () => {
  it("blocks mismatched registration passwords and reveals password", () => {
    render(<Login onSuccess={vi.fn()} notice={null} themeSwitcher={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Create Account" }));
    fireEvent.change(screen.getByLabelText("username"), { target: { value: "user" } });
    const password = screen.getByLabelText("Password") as HTMLInputElement;
    fireEvent.change(password, { target: { value: "password1" } });
    fireEvent.change(screen.getByLabelText("Confirm Password"), { target: { value: "different1" } });
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(password.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "CREATE ACCOUNT" }));
    expect(screen.getByRole("alert").textContent).toBe("Incorrect password please re-enter");
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(register).not.toHaveBeenCalled();
  });
});

describe("theme preference", () => {
  it("persists a selected theme across remounts", () => {
    function Widget() {
      const theme = useTheme();
      return <ThemeSwitcher preference={theme.preference} onSelect={theme.selectTheme} />;
    }
    const first = render(<Widget />);
    fireEvent.click(screen.getByRole("button", { name: "Dark theme" }));
    expect(localStorage.getItem("procurement-theme")).toBe("dark");
    first.unmount();
    render(<Widget />);
    expect(screen.getByRole("button", { name: "Dark theme" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("draft protection", () => {
  it("warns before navigation and browser unload only when dirty", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const leave = vi.fn();
    function Guard({ dirty }: { dirty: boolean }) {
      const confirmLeave = useDraftLeaveWarning(dirty);
      return <button onClick={() => { if (confirmLeave(dirty)) leave(); }}>Leave</button>;
    }
    const view = render(<Guard dirty />);
    fireEvent.click(screen.getByText("Leave"));
    expect(confirm).toHaveBeenCalledOnce();
    expect(leave).not.toHaveBeenCalled();
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    view.rerender(<Guard dirty={false} />);
    fireEvent.click(screen.getByText("Leave"));
    expect(leave).toHaveBeenCalledOnce();
    const cleanEvent = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);
    confirm.mockRestore();
  });

  it("tracks edits, reversions and successful browser saves", async () => {
    const onDirtyChange = vi.fn();
    render(<GenerateEmailView onDirtyChange={onDirtyChange} />);
    const input = await screen.findByLabelText("Tender / RFQ reference");
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    fireEvent.change(input, { target: { value: "RFQ-1" } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    fireEvent.change(input, { target: { value: "" } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    fireEvent.change(input, { target: { value: "RFQ-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
  });

  it("does not mark edits made during an asynchronous save as saved", async () => {
    const email = { edited: true, subject: "Subject", body: "Body", summary: {}, available_attachments: [] };
    const job = { id: "run1", email_draft: email } as Job;
    let finish!: (value: Job) => void;
    vi.mocked(saveEmailDraft).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const onDirtyChange = vi.fn();
    render(<GenerateEmailView job={job} onDirtyChange={onDirtyChange} />);
    const input = await screen.findByLabelText("Tender / RFQ reference");
    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    fireEvent.change(input, { target: { value: "second" } });
    await act(async () => finish({ ...job, email_draft: { ...email, updated_at: new Date().toISOString() } } as Job));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
  });
});
