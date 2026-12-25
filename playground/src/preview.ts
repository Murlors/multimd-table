export type PreviewScheme = "light dark" | "light" | "dark";

/** Wrap wide tables in a keyboard-scrollable horizontal container while preserving merged-cell structure. */
function wrapTables(html: string): string {
  return html
    .replaceAll(
      "<table>",
      '<div class="table-scroll" tabindex="0" role="region" aria-label="Rendered table"><table>',
    )
    .replaceAll("</table>", "</table></div>");
}

/** srcdoc with an empty sandbox: the preview only renders content and cannot run scripts, fetch remote resources, or navigate. */
export function previewDocument(html: string, scheme: PreviewScheme = "light dark"): string {
  const pinned = scheme === "light" || scheme === "dark" ? ` data-theme="${scheme}"` : "";
  const body = html
    ? wrapTables(html)
    : '<div class="empty"><strong>Nothing to preview yet.</strong>Write a Markdown table on the left, or load an example.</div>';

  return `<!doctype html><html lang="en"${pinned}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="text-scale" content="scale">
<meta name="color-scheme" content="${scheme}">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<style>
:root{
  color-scheme:${scheme};
  --ink-light:#1f3026;--ink-dark:#e4eee5;
  --muted-light:#526257;--muted-dark:#a2b4a7;
  --line-light:#d3dcd2;--line-dark:#344439;
  --head-light:#ebf1ea;--head-dark:#223228;
  --span-light:#f6faf6;--span-dark:#1d2922;
  --code-light:#edf3ec;--code-dark:#223228;
  --accent-light:#166e5b;--accent-dark:#9ad4ad;
  --surface-light:#ffffff;--surface-dark:#19221d;
  --scroll-light:#c2cdc1;--scroll-dark:#3c4f42;
  --ink:var(--ink-light);--muted:var(--muted-light);--line:var(--line-light);
  --head:var(--head-light);--span:var(--span-light);--code:var(--code-light);
  --accent:var(--accent-light);--surface:var(--surface-light);--scroll:var(--scroll-light);
}
:root[data-theme="dark"]{
  --ink:var(--ink-dark);--muted:var(--muted-dark);--line:var(--line-dark);
  --head:var(--head-dark);--span:var(--span-dark);--code:var(--code-dark);
  --accent:var(--accent-dark);--surface:var(--surface-dark);--scroll:var(--scroll-dark);
}
@media(prefers-color-scheme:dark){
  :root:not([data-theme="light"]){
    --ink:var(--ink-dark);--muted:var(--muted-dark);--line:var(--line-dark);
    --head:var(--head-dark);--span:var(--span-dark);--code:var(--code-dark);
    --accent:var(--accent-dark);--surface:var(--surface-dark);--scroll:var(--scroll-dark);
  }
}
@supports(color:light-dark(white,black)){
  :root{
    --ink:light-dark(var(--ink-light),var(--ink-dark));
    --muted:light-dark(var(--muted-light),var(--muted-dark));
    --line:light-dark(var(--line-light),var(--line-dark));
    --head:light-dark(var(--head-light),var(--head-dark));
    --span:light-dark(var(--span-light),var(--span-dark));
    --code:light-dark(var(--code-light),var(--code-dark));
    --accent:light-dark(var(--accent-light),var(--accent-dark));
    --surface:light-dark(var(--surface-light),var(--surface-dark));
    --scroll:light-dark(var(--scroll-light),var(--scroll-dark));
  }
}
*{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:var(--scroll) transparent}
@supports not (scrollbar-color:auto){
  *{scrollbar-width:auto}
  *::-webkit-scrollbar{width:8px;height:8px}
  *::-webkit-scrollbar-thumb{background:var(--scroll);border-radius:4px}
  *::-webkit-scrollbar-track{background:transparent}
}
body{margin:0;padding:1.125rem 1.375rem;color:var(--ink);background:var(--surface);font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:0.9375rem;line-height:1.55;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
.table-scroll{overflow-x:auto;max-inline-size:100%;margin:0 0 1.25rem}
.table-scroll:last-child{margin-bottom:0}
.table-scroll:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;margin:0}
caption{text-align:left;font-size:1.125rem;font-weight:600;letter-spacing:-0.02em;line-height:1.35;padding:0 0 0.875rem;color:var(--ink)}
caption[style*="bottom"]{padding:0.875rem 0 0}
th,td{padding:0.6875rem 0.875rem;border:1px solid var(--line);vertical-align:top;min-width:3.75rem}
th{background:var(--head);font-weight:600;text-align:left}
tbody+tbody{border-top:2px solid var(--muted)}
td[rowspan]{background:var(--span)}
.extend{white-space:normal}
a{color:var(--accent);text-underline-offset:0.2em}
code{font-family:ui-monospace,"SFMono-Regular",Consolas,monospace;font-size:0.875em;background:var(--code);padding:0.125em 0.3em;border-radius:0.25rem}
pre{white-space:pre-wrap;background:var(--code);padding:0.875rem;border-radius:0.375rem;margin:0 0 1rem}
pre:last-child{margin-bottom:0}
pre code{padding:0;background:transparent}
td>:first-child,th>:first-child{margin-top:0}
td>:last-child,th>:last-child{margin-bottom:0}
p{margin:0 0 0.875rem}
p:last-child{margin-bottom:0}
ul,ol{margin:0 0 0.875rem;padding-left:1.25rem}
ul:last-child,ol:last-child{margin-bottom:0}
img{display:none}
::selection{background:var(--head);color:var(--ink)}
.empty{padding:3.5rem 0.5rem;color:var(--muted);text-align:center}
.empty strong{display:block;color:var(--ink);font-weight:600;font-size:1rem;margin-bottom:0.375rem}
@media(max-width:30em){body{padding:1rem}th,td{padding:0.5625rem 0.625rem;font-size:0.8125rem}caption{font-size:1rem}}
@media(forced-colors:active){th,td{border-color:CanvasText}tbody+tbody{border-top-color:CanvasText}}
</style></head><body>${body}</body></html>`;
}
