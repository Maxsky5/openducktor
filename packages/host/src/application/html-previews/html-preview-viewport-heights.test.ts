import { describe, expect, test } from "bun:test";
import { rewriteHtmlPreviewViewportHeights } from "./html-preview-viewport-heights";

describe("rewriteHtmlPreviewViewportHeights", () => {
  test("rewrites viewport height CSS units in style elements and style attributes", () => {
    expect(
      rewriteHtmlPreviewViewportHeights(
        "<style>body { min-height: 100vh; } .hero { height: 50dvh; }</style>",
      ),
    ).toBe("<style>body { min-height: 800px; } .hero { height: 400px; }</style>");
    expect(rewriteHtmlPreviewViewportHeights('<div style="max-height: .5svh">x</div>')).toBe(
      '<div style="max-height: 4px">x</div>',
    );
    expect(rewriteHtmlPreviewViewportHeights("<div style=height:80lvh>x</div>")).toBe(
      "<div style=height:640px>x</div>",
    );
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<div style="height: calc(100vh - 2rem); margin-top: -10vh; min-height: 1e1vh">x</div>',
      ),
    ).toBe('<div style="height: calc(800px - 2rem); margin-top: -80px; min-height: 80px">x</div>');
  });

  test("rewrites vb and vmax with their prefixes and keeps vmin", () => {
    expect(
      rewriteHtmlPreviewViewportHeights(
        "<style>.a { height: 50vb; min-height: 25dvb; max-height: 100svmax; width: 10vmin; }</style>",
      ),
    ).toBe(
      "<style>.a { height: 400px; min-height: 200px; max-height: 800px; width: 10vmin; }</style>",
    );
  });

  test("rewrites Tailwind viewport height classes and keeps variants and important markers", () => {
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<div class="flex min-h-screen flex-col md:h-dvh max-h-svh lg:!h-[85vh] h-[120vh]! [&_p]:h-lvh">x</div>',
      ),
    ).toBe(
      '<div class="flex min-h-[800px] flex-col md:h-[800px] max-h-[800px] lg:!h-[680px] h-[960px]! [&_p]:h-[800px]">x</div>',
    );
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<main class="h-[calc(100vh-4rem)] min-h-[calc(100dvh_-_2rem)] max-h-[min(50vmax,40rem)]">x</main>',
      ),
    ).toBe(
      '<main class="h-[calc(800px-4rem)] min-h-[calc(800px_-_2rem)] max-h-[min(400px,40rem)]">x</main>',
    );
  });

  test("rewrites viewport lengths in every Tailwind arbitrary value, as the CSS rewrite does", () => {
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<div class="w-[50vh] mt-[100vh] sm:[height:100vh] size-[25dvh]">x</div>',
      ),
    ).toBe('<div class="w-[400px] mt-[800px] sm:[height:800px] size-[200px]">x</div>');
  });

  test("keeps classes that a style rule of the page defines and rewrites that rule", () => {
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<style>.min-h-screen{min-height:100vh}.h-\\[80vh\\]{height:80vh}</style><div class="min-h-screen h-[80vh] max-h-screen">x</div>',
      ),
    ).toBe(
      '<style>.min-h-screen{min-height:800px}.h-\\[80vh\\]{height:640px}</style><div class="min-h-screen h-[80vh] max-h-[800px]">x</div>',
    );
  });

  test("keeps operators, signs, and custom property names in Tailwind arbitrary values", () => {
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<div class="h-[calc(100%+20vh)] min-h-[calc(var(--header)+50vh)] max-h-[calc(theme(spacing.16)-0vh)] md:h-[var(--h-100vh)]">x</div>',
      ),
    ).toBe(
      '<div class="h-[calc(100%+160px)] min-h-[calc(var(--header)+400px)] max-h-[calc(theme(spacing.16)-0px)] md:h-[var(--h-100vh)]">x</div>',
    );
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<div style="margin-top: -0vh; height: calc(100% + -10vh); --h-100vh: 1px">x</div>',
      ),
    ).toBe('<div style="margin-top: -0px; height: calc(100% + -80px); --h-100vh: 1px">x</div>');
  });

  test("keeps a style element whole when its CSS names raw-text tags or opens an HTML comment", () => {
    const html = (height: string, minHeight: string) => `
        <style>
          /* Style <textarea>, <iframe>, <script>, and <template> embeds. */ <!--
          .hero { min-height: ${height}; } -->
        </style>
        <main class="${minHeight}">
          <p>Do not use 100vh in fluid layouts.</p>
          <template><div class="h-screen"></div></template>
          <script>const tmpl = \`height: 50vh\`;</script>
        </main>`;
    expect(rewriteHtmlPreviewViewportHeights(html("100vh", "min-h-screen"))).toBe(
      html("800px", "min-h-[800px]"),
    );
  });

  test("matches style elements by exact tag name and reads quoted > in their attributes", () => {
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<style media="(width > 400px)">body { height: 100vh; }</style>',
      ),
    ).toBe('<style media="(width > 400px)">body { height: 800px; }</style>');
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<style-guide class="min-h-screen"><p>height: 100vh</p></style-guide>',
      ),
    ).toBe('<style-guide class="min-h-[800px]"><p>height: 100vh</p></style-guide>');
  });

  test("leaves comments, scripts, templates, prose, CSS strings, URLs, and base64 payloads unchanged", () => {
    const html = `
        <!doctype html>
        <!-- <div style="height: 100vh" class="min-h-screen"></div> -->
        <style>/* height: 100vh */ .card::after { content: "100vh"; background: url(a/100vh.png); } .h\\:100vh { min-height: 240px; }</style>
        <p>Do not write style="height: 100vh" or class="min-h-screen" in reports.</p>
        <script>const example = '<div style="height:100vh" class="min-h-screen"></div>';</script>
        <template><div style="height: 100vh" class="h-screen"></div></template>
        <img src="data:image/png;base64,AAAA1vhBBBB" alt="chart" />
      `;
    expect(rewriteHtmlPreviewViewportHeights(html)).toBe(html);
  });

  test("leaves ordinary Tailwind heights and non-viewport units unchanged", () => {
    const html =
      '<div class="h-full min-h-0 h-64 max-w-screen-lg h-[400px] w-[50vmin] h-[100vw]" style="height: 400px; width: 100vw">ok</div>';
    expect(rewriteHtmlPreviewViewportHeights(html)).toBe(html);
  });

  test("ignores viewport height examples inside other quoted attributes and rewrites adjacent HTML5 attributes", () => {
    const quoted = `<div title='Avoid class="h-screen"' data-doc='style="height: 100vh"'>ok</div>`;
    expect(rewriteHtmlPreviewViewportHeights(quoted)).toBe(quoted);
    expect(
      rewriteHtmlPreviewViewportHeights(
        '<div id="a"style="height:100vh">a</div><div id="b"class="min-h-screen">b</div>',
      ),
    ).toBe('<div id="a"style="height:800px">a</div><div id="b"class="min-h-[800px]">b</div>');
  });
});
