// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AssistantChat from "../src/components/AssistantChat";
import { sendAssistantChat } from "../src/api";

vi.mock("../src/api", () => ({ sendAssistantChat: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("sends a question, displays the reply and includes prior turns in follow-ups", async () => {
  vi.mocked(sendAssistantChat).mockResolvedValueOnce("A valve controls flow.").mockResolvedValueOnce("Check the pressure rating.");
  render(<AssistantChat />);
  const launcher = screen.getByLabelText("Ask V-SMART assistant");
  fireEvent.change(launcher, { target: { value: "What is a valve?" } });
  fireEvent.keyDown(launcher, { key: "Enter" });
  expect(screen.getByRole("region", { name: "V-SMART assistant" })).toBeTruthy();
  await screen.findByText("A valve controls flow.");
  expect(vi.mocked(sendAssistantChat).mock.calls[0][0]).toEqual([{ role: "user", text: "What is a valve?" }]);
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "What next?" } });
  fireEvent.click(screen.getByRole("button", { name: "Send ↑" }));
  await screen.findByText("Check the pressure rating.");
  expect(vi.mocked(sendAssistantChat).mock.calls[1][0]).toEqual([
    { role: "user", text: "What is a valve?" },
    { role: "assistant", text: "A valve controls flow." },
    { role: "user", text: "What next?" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Clear chat" }));
  expect(screen.queryByText("A valve controls flow.")).toBeNull();
});

it("keeps a failed question available for retry", async () => {
  vi.mocked(sendAssistantChat).mockRejectedValueOnce(new Error("Gemini quota reached"));
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: "Open assistant" }));
  const question = screen.getByLabelText("Your question") as HTMLTextAreaElement;
  fireEvent.change(question, { target: { value: "Explain this valve" } });
  fireEvent.click(screen.getByRole("button", { name: "Send ↑" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toBe("Gemini quota reached");
  expect(question.value).toBe("Explain this valve");
  expect(screen.getByRole("button", { name: "Send ↑" }).hasAttribute("disabled")).toBe(false);
});

it("minimizes and restores the conversation and unsent question", async () => {
  vi.mocked(sendAssistantChat).mockResolvedValueOnce("A valve controls flow.");
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: "Open assistant" }));
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "What is a valve?" } });
  fireEvent.click(screen.getByRole("button", { name: "Send ↑" }));
  await screen.findByText("A valve controls flow.");
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Follow-up" } });
  fireEvent.click(within(screen.getByRole("region", { name: "V-SMART assistant" }))
    .getByRole("button", { name: "Minimize assistant" }));
  expect(screen.queryByRole("region", { name: "V-SMART assistant" })).toBeNull();
  const restore = screen.getByRole("button", { name: "Restore V-SMART assistant" });
  expect(document.activeElement).toBe(restore);
  fireEvent.click(restore);
  expect(screen.getByText("A valve controls flow.")).toBeTruthy();
  expect((screen.getByLabelText("Your question") as HTMLTextAreaElement).value).toBe("Follow-up");
  expect(vi.mocked(sendAssistantChat)).toHaveBeenCalledTimes(1);
});

it("prevents duplicate requests and aborts when the assistant unmounts", async () => {
  let resolve!: (value: string) => void;
  vi.mocked(sendAssistantChat).mockImplementation(() => new Promise((done) => { resolve = done; }));
  const view = render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: "Open assistant" }));
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Send ↑" }));
  await waitFor(() => expect(screen.getByText("Gemini is thinking…")).toBeTruthy());
  expect(vi.mocked(sendAssistantChat)).toHaveBeenCalledTimes(1);
  fireEvent.click(within(screen.getByRole("region", { name: "V-SMART assistant" }))
    .getByRole("button", { name: "Minimize assistant" }));
  expect(screen.getByRole("button", { name: "Restore V-SMART assistant" }).textContent).toContain("Gemini is thinking");
  fireEvent.click(screen.getByRole("button", { name: "Restore V-SMART assistant" }));
  expect(screen.getByText("Gemini is thinking…")).toBeTruthy();
  const signal = vi.mocked(sendAssistantChat).mock.calls[0][1];
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => resolve("Late reply"));
});
