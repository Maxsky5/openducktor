import { describe, expect, test } from "bun:test";
import {
  HTML_PREVIEW_CONTENT_SECURITY_POLICY,
  HTML_PREVIEW_RESTORE_LIMITS,
  HTML_PREVIEW_SANDBOX,
  ODT_HTML_PREVIEW_MAX_BYTES,
  ODT_HTML_PREVIEW_MAX_IMAGE_BYTES,
  ODT_HTML_PREVIEW_MAX_STORED_BYTES,
  ODT_HTML_PREVIEW_TITLE_MAX_CHARS,
  OdtPublishHtmlInputSchema,
  odtHtmlPreviewByteSize,
} from "@openducktor/contracts";

describe("HTML preview contracts", () => {
  test("accepts exactly one of html or path and rejects blank values", () => {
    expect(
      OdtPublishHtmlInputSchema.parse({
        title: "  Weekly report  ",
        html: "  <p>Ready</p>  ",
      }),
    ).toEqual({ title: "Weekly report", html: "  <p>Ready</p>  " });

    expect(
      OdtPublishHtmlInputSchema.parse({
        title: "Weekly report",
        path: "  /tmp/report.html  ",
      }),
    ).toEqual({ title: "Weekly report", path: "/tmp/report.html" });

    expect(OdtPublishHtmlInputSchema.safeParse({ title: "Report" }).success).toBe(false);
    expect(
      OdtPublishHtmlInputSchema.safeParse({
        title: "Report",
        html: "<p>Ready</p>",
        path: "/tmp/report.html",
      }).success,
    ).toBe(false);
    expect(OdtPublishHtmlInputSchema.safeParse({ title: " ", html: "<p>Ready</p>" }).success).toBe(
      false,
    );
    expect(OdtPublishHtmlInputSchema.safeParse({ title: "Report", html: " \n " }).success).toBe(
      false,
    );
    expect(OdtPublishHtmlInputSchema.safeParse({ title: "Report", path: "  " }).success).toBe(
      false,
    );
  });

  test("limits the title and the UTF-8 size of inline html", () => {
    expect(
      OdtPublishHtmlInputSchema.safeParse({
        title: "t".repeat(ODT_HTML_PREVIEW_TITLE_MAX_CHARS + 1),
        html: "<p>Ready</p>",
      }).success,
    ).toBe(false);

    const fit = "a".repeat(ODT_HTML_PREVIEW_MAX_BYTES);
    expect(OdtPublishHtmlInputSchema.safeParse({ title: "Report", html: fit }).success).toBe(true);
    expect(odtHtmlPreviewByteSize("é")).toBe(2);
    expect(
      OdtPublishHtmlInputSchema.safeParse({
        title: "Report",
        html: `${fit}é`,
      }).success,
    ).toBe(false);
    expect(ODT_HTML_PREVIEW_MAX_IMAGE_BYTES).toBe(10 * 1024 * 1024);
    expect(ODT_HTML_PREVIEW_MAX_STORED_BYTES).toBe(25 * 1024 * 1024);
  });

  test("limits what a preview page can do", () => {
    expect(HTML_PREVIEW_SANDBOX).toBe("allow-scripts allow-forms");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).toContain("connect-src https:");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).toContain("frame-src 'none'");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).not.toContain("allow-same-origin");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).not.toContain("sandbox");
  });

  test("pins the restore limits that the docs quote", () => {
    expect(HTML_PREVIEW_RESTORE_LIMITS).toEqual({
      perWindow: 3,
      windowMs: 1000,
      perGeneration: 5,
    });
  });
});
