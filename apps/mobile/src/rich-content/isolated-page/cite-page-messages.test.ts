import { describe, expect, test } from "bun:test";
import { CITE_PAGE_CHANNEL, type CitePageInbound } from "./cite-page-messages";
import { decodePageMessage, decodePageToAppMessage, encodePageMessage } from "./page-channel";

const show: CitePageInbound = {
  type: "cite_show",
  text: "First paragraph.\n\nSecond paragraph.",
  colors: { text: "#020618", selection: "#7f22fe40" },
  fontSize: 15,
  lineHeight: 24,
  fontScale: 1.2,
};

describe("cite page channel", () => {
  test("sends the text to show", () => {
    const encoded = encodePageMessage(CITE_PAGE_CHANNEL.inbound, show);
    expect(decodePageMessage(CITE_PAGE_CHANNEL.inbound, encoded)).toEqual({
      ok: true,
      message: show,
    });
  });

  test("refuses a color that is not a hex color", () => {
    const colors = { ...show.colors, text: "red; background: url(x)" };
    expect(() => encodePageMessage(CITE_PAGE_CHANNEL.inbound, { ...show, colors })).toThrow(
      "An isolated page message is not valid",
    );
  });

  test("reads a selection and an empty selection", () => {
    expect(
      decodePageToAppMessage(
        CITE_PAGE_CHANNEL.outbound,
        '{"type":"cite_selection","start":3,"end":9}',
      ),
    ).toEqual({
      ok: true,
      message: { kind: "message", message: { type: "cite_selection", start: 3, end: 9 } },
    });
    expect(
      decodePageToAppMessage(
        CITE_PAGE_CHANNEL.outbound,
        '{"type":"cite_selection","start":4,"end":4}',
      ).ok,
    ).toBe(true);
  });

  test("rejects a selection that ends before it starts", () => {
    const decoded = decodePageToAppMessage(
      CITE_PAGE_CHANNEL.outbound,
      '{"type":"cite_selection","start":9,"end":3}',
    );
    expect(decoded.ok).toBe(false);
  });

  test("rejects a negative offset and an unknown message", () => {
    expect(
      decodePageToAppMessage(
        CITE_PAGE_CHANNEL.outbound,
        '{"type":"cite_selection","start":-1,"end":3}',
      ).ok,
    ).toBe(false);
    expect(decodePageToAppMessage(CITE_PAGE_CHANNEL.outbound, '{"type":"cite_copy"}').ok).toBe(
      false,
    );
  });

  test("reads page_ready", () => {
    expect(decodePageToAppMessage(CITE_PAGE_CHANNEL.outbound, '{"type":"page_ready"}')).toEqual({
      ok: true,
      message: { kind: "ready" },
    });
  });
});
