import { describe, expect, it, vi, afterEach } from "vitest";
import { TelegramService, escapeHtml } from "../src/services/telegram";

describe("TelegramService & HTML Escaping", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("escapeHtml escapes &, <, and >", () => {
    expect(escapeHtml("A & B <tag> > value")).toBe("A &amp; B &lt;tag&gt; &gt; value");
    expect(escapeHtml("")).toBe("");
    expect(escapeHtml("normal text")).toBe("normal text");
  });

  it("retries without parse_mode on HTTP 400 entity parse error across sendMessage, sendMessageGetId, sendPhoto, and editMessageText", async () => {
    const tg = new TelegramService("bot_token_123");

    const entityErrResponse = () => ({
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({
          ok: false,
          error_code: 400,
          description: "Bad Request: can't parse entities: Can't find end of the entity",
        }),
    });

    // 1. sendMessage
    const sendMsgMock = vi
      .fn()
      .mockResolvedValueOnce(entityErrResponse())
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true }) });
    global.fetch = sendMsgMock as any;

    expect(await tg.sendMessage(123, "bad *markdown_text")).toBe(true);
    expect(sendMsgMock).toHaveBeenCalledTimes(2);
    const secondSendBody = JSON.parse(sendMsgMock.mock.calls[1][1].body);
    expect(secondSendBody.parse_mode).toBeUndefined();

    // 2. sendMessageGetId
    const sendGetIdMock = vi
      .fn()
      .mockResolvedValueOnce(entityErrResponse())
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 777 } }),
      });
    global.fetch = sendGetIdMock as any;

    expect(await tg.sendMessageGetId(123, "bad *markdown_text")).toBe(777);
    expect(sendGetIdMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(sendGetIdMock.mock.calls[1][1].body).parse_mode).toBeUndefined();

    // 3. sendPhoto
    const sendPhotoMock = vi
      .fn()
      .mockResolvedValueOnce(entityErrResponse())
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true }) });
    global.fetch = sendPhotoMock as any;

    expect(await tg.sendPhoto(123, "https://example.com/qr.png", { caption: "bad *cap" })).toBe(
      true
    );
    expect(sendPhotoMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(sendPhotoMock.mock.calls[1][1].body).parse_mode).toBeUndefined();

    // 4. editMessageText
    const editMock = vi
      .fn()
      .mockResolvedValueOnce(entityErrResponse())
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true }) });
    global.fetch = editMock as any;

    expect(await tg.editMessageText(123, 777, "bad *edit")).toBe(true);
    expect(editMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(editMock.mock.calls[1][1].body).parse_mode).toBeUndefined();
  });

  it("does not retry on non-entity errors such as 403 or 400 message is not modified", async () => {
    const tg = new TelegramService("bot_token_123");
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => "Bad Request: message is not modified",
    });
    global.fetch = mockFetch as any;

    expect(await tg.editMessageText(123, 1, "same text")).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
