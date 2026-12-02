// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../src/App";
import { getCurrentUser } from "../src/api";

vi.mock("../src/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/api")>(),
  getCurrentUser: vi.fn(),
  listHistory: vi.fn().mockResolvedValue([]),
  getQuotaStatus: vi.fn().mockResolvedValue(null),
}));
vi.mock("../src/components/Dashboard", () => ({ default: () => <div>Dashboard workspace</div> }));
vi.mock("../src/components/ClientContractorWorkspace", () => ({ default: () => null }));
vi.mock("../src/components/GenerateEmailView", () => ({ default: () => null }));
vi.mock("../src/components/AiSettings", () => ({ default: () => null }));
vi.mock("../src/components/ThemeSwitcher", () => ({
  default: () => null,
  useTheme: () => ({ preference: "dark", selectTheme: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

it("returns to sign-in and displays the expiry notice at the server cutoff", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T15:59:50Z"));
  vi.mocked(getCurrentUser).mockResolvedValue({
    user: { id: "user", username: "user", role: "user", ai_provider: "gemini", keys: {} },
    expires_at: Math.floor(Date.now() / 1000) + 10,
  } as Awaited<ReturnType<typeof getCurrentUser>>);
  render(<App />);
  await act(async () => {});
  expect(screen.getByText("Dashboard workspace")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Search runs and directory" }));
  expect(screen.getByRole("dialog", { name: "Search runs and directory" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close search" }));
  await act(async () => { vi.advanceTimersByTime(9_999); });
  expect(screen.getByText("Dashboard workspace")).toBeTruthy();
  await act(async () => { vi.advanceTimersByTime(1); });
  expect(screen.getByText("Welcome back")).toBeTruthy();
  expect(screen.getByText("Session expired. Please sign in again.")).toBeTruthy();
  expect(localStorage.getItem("procurement-session-expiry")).toBeNull();
});
