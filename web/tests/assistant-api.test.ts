// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { sendAssistantChat } from "../src/api";

afterEach(() => vi.restoreAllMocks());

it("sends only the selected chat messages and reports provider errors", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(JSON.stringify({ reply: "Hello" }), { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "Gemini quota reached" }), { status: 429 }));
  const messages = [{ role: "user" as const, text: "Hello" }];
  const signal = new AbortController().signal;
  expect(await sendAssistantChat(messages, signal)).toBe("Hello");
  expect(fetchMock.mock.calls[0][0]).toBe("/api/assistant/chat");
  const options = fetchMock.mock.calls[0][1];
  expect(JSON.parse(String(options?.body))).toEqual({ messages });
  expect(options?.credentials).toBe("include");
  expect(options?.signal).toBe(signal);
  await expect(sendAssistantChat(messages, signal)).rejects.toThrow("Gemini quota reached");
});
