import { examples, initialOptions, optionKeys, type Settings } from "./examples.ts";
import { applyWritten, decodeState, encodeState } from "./state.ts";
import { previewDocument, type PreviewScheme } from "./preview.ts";
import type { Result } from "./document.ts";
import type { Request, Response } from "./worker.ts";

const THEME_KEY = "multimd-playground-theme";

function element<T extends HTMLElement>(id: string): T {
  const value = document.getElementById(id);
  if (!value) throw new Error(`Missing Playground element: ${id}`);
  return value as T;
}

const source = element<HTMLTextAreaElement>("source");
const selector = element<HTMLSelectElement>("example");
let preview = element<HTMLIFrameElement>("preview");
const model = element<HTMLPreElement>("model");
const written = element<HTMLPreElement>("written");
const status = element("parse-status");
const summary = element("summary");
const notice = element("notice");
const liveFeedback = element("live-feedback");
const shareButton = element<HTMLButtonElement>("share");
const copySourceButton = element<HTMLButtonElement>("copy-source");
const copyOutput = element<HTMLButtonElement>("copy-output");
const apply = element<HTMLButtonElement>("apply-written");
const copyInstallButton = element<HTMLButtonElement>("copy-install");
const installCommand = element("install-command");
const installTabs = [...document.querySelectorAll<HTMLButtonElement>(".install-tabs [role=radio]")];
const themeToggle = element<HTMLButtonElement>("theme-toggle");
const colorSchemeMeta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
const tabs = [...document.querySelectorAll<HTMLButtonElement>("[role=tab]")];

let view = "preview";
let result: Result | null = null;
let lastHtml = "";
let modelText: string | null = null;
let modelRendered = false;
let revision = 0;
let timer: ReturnType<typeof setTimeout>;
let worker: Worker | null = null;
let workerReady = false;
let currentSource = "";
let pending = true;
const copyTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();

const options = (): Settings =>
  Object.fromEntries(
    optionKeys.map((key) => [key, element<HTMLInputElement>(key).checked]),
  ) as Settings;

function setOptions(settings: Settings) {
  for (const key of optionKeys) element<HTMLInputElement>(key).checked = settings[key];
}

function readStoredTheme(): "light" | "dark" | null {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function currentScheme(): PreviewScheme {
  const content = colorSchemeMeta?.getAttribute("content");
  return content === "light" || content === "dark" ? content : "light dark";
}

function setNotice(text: string, kind: "info" | "error" = "info") {
  notice.textContent = text;
  if (kind === "error") notice.dataset.kind = "error";
  else delete notice.dataset.kind;
}

function announce(text: string) {
  liveFeedback.textContent = "";
  queueMicrotask(() => {
    liveFeedback.textContent = text;
  });
}

function setStatus(text: string, kind = "ready") {
  status.textContent = text;
  status.dataset.kind = kind;
}

function flashCopied(button: HTMLButtonElement, doneLabel?: string) {
  const label = doneLabel ? button.querySelector<HTMLElement>(".button-label") : null;
  const original = label ? (button.dataset.label ?? label.textContent ?? "") : "";
  if (label) {
    button.dataset.label = original;
    label.textContent = doneLabel!;
  }
  const previous = copyTimers.get(button);
  if (previous) clearTimeout(previous);
  button.dataset.copied = "true";
  copyTimers.set(
    button,
    setTimeout(() => {
      delete button.dataset.copied;
      if (label) label.textContent = original;
      copyTimers.delete(button);
    }, 1800),
  );
}

function updateActions() {
  copyOutput.hidden = view === "preview";
  apply.hidden = view !== "write";
  element("preview-note").hidden = view !== "preview";
  copyOutput.disabled = pending || !result?.table || (view === "write" && result.written === null);
  apply.disabled = pending || result?.written == null;
}

// Use a fresh sandboxed document for each result so reusing the iframe does not leave a blank srcdoc preview;
// pass the theme explicitly because Safari iframes do not inherit parent color-scheme overrides.
function updatePreview(html: string) {
  lastHtml = html;
  const frame = preview.cloneNode(false) as HTMLIFrameElement;
  frame.srcdoc = previewDocument(html, currentScheme());
  preview.replaceWith(frame);
  preview = frame;
}

function applyTheme(stored: "light" | "dark" | null) {
  if (colorSchemeMeta) colorSchemeMeta.setAttribute("content", stored ?? "light dark");
  updatePreview(lastHtml);
}

function toggleTheme() {
  const system: "light" | "dark" = darkMedia.matches ? "dark" : "light";
  const scheme = currentScheme();
  const rendered: "light" | "dark" = scheme === "light dark" ? system : scheme;
  const target: "light" | "dark" = rendered === "dark" ? "light" : "dark";
  // Clear the stored override when matching the system theme so the page follows system changes again.
  const nextStored = target === system ? null : target;
  try {
    if (nextStored) localStorage.setItem(THEME_KEY, nextStored);
    else localStorage.removeItem(THEME_KEY);
  } catch {
    // Still apply in the current page when storage persistence is unavailable.
  }
  applyTheme(nextStored);
}

function formattedModel(): string {
  if (!result?.table) return "";
  modelText ??= JSON.stringify(result.table, null, 2);
  return modelText;
}

function syncModelView() {
  if (modelRendered || view !== "model") return;
  model.textContent = formattedModel();
  modelRendered = true;
}

function show(next: Result) {
  pending = false;
  result = next;
  modelText = null;
  modelRendered = false;
  updatePreview(next.html);
  syncModelView();
  written.textContent = next.written ?? "";
  element("model-empty").hidden = !!next.table;
  element("write-empty").hidden = next.written !== null;
  element("write-empty").textContent =
    next.writeError ?? "Start with a table to see its canonical Markdown.";
  if (next.table) {
    const rows = next.table.sections.reduce((count, section) => count + section.rows.length, 0);
    summary.textContent = `${next.table.columns.length} columns · ${rows} rows · ${next.table.sections.length} sections`;
    setStatus(
      next.writeError ? "Parsed · cannot write back" : "Table parsed",
      next.writeError ? "warning" : "ready",
    );
  } else {
    summary.textContent = "No leading table";
    setStatus(source.value.trim() ? "No leading table" : "Empty", "idle");
  }
  updateActions();
}

function fail(message: string) {
  show({ html: "", table: null, written: null, writeError: message });
  summary.textContent = "Unable to update";
  setStatus("Check your input", "error");
  setNotice(message, "error");
}

function run() {
  clearTimeout(timer);
  if (!worker || !workerReady) return;
  currentSource = source.value;
  worker.postMessage({ id: revision, source: currentSource, options: options() } satisfies Request);
}

function schedule() {
  revision++;
  element("characters").textContent = `${source.value.length.toLocaleString()} characters`;
  if (!worker) return;
  setNotice("");
  pending = true;
  updateActions();
  setStatus(workerReady ? "Updating…" : "Loading parser…", "idle");
  clearTimeout(timer);
  timer = setTimeout(run, 120);
}

function loadExample() {
  const example = examples[Number(selector.value)] ?? examples[0]!;
  source.value = example.source;
  setOptions(example.options);
  history.replaceState(null, "", location.pathname + location.search);
  schedule();
}

function loadShared() {
  if (!location.hash) return false;
  try {
    const saved = decodeState(location.hash.slice(1));
    source.value = saved.source;
    setOptions(saved.options);
    return true;
  } catch (error) {
    setNotice(error instanceof Error ? error.message : "This share link is invalid.", "error");
    return false;
  }
}

async function copy(
  text: string,
  confirmation: string,
  button: HTMLButtonElement,
  doneLabel?: string,
) {
  try {
    await navigator.clipboard.writeText(text);
    setNotice("");
    flashCopied(button, doneLabel);
    announce(confirmation);
  } catch {
    setNotice("Clipboard access is unavailable. Select and copy the text manually.", "error");
  }
}

for (const [index, example] of examples.entries())
  selector.add(new Option(example.name, String(index)));
source.value = examples[0]!.source;
setOptions(initialOptions);
loadShared();
const initialNotice = notice.textContent ?? "";
const initialNoticeKind = notice.dataset.kind === "error" ? "error" : "info";
updatePreview("");

try {
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }: MessageEvent<Response>) => {
    if ("ready" in data) {
      workerReady = true;
      run();
      return;
    }
    // Accept only the latest revision so stale worker responses never overwrite active edits.
    if (data.id !== revision) return;
    if ("result" in data) show(data.result);
    else fail(data.error);
  };
  worker.onerror = () => {
    worker?.terminate();
    worker = null;
    fail(
      "The parser could not load. Reload the page and check that WebAssembly is allowed by your browser.",
    );
    setStatus("Parser unavailable", "error");
  };
  schedule();
  setNotice(initialNotice, initialNoticeKind);
} catch {
  worker?.terminate();
  worker = null;
  fail("This Playground needs Web Workers and WebAssembly. Try a current browser.");
  setStatus("Parser unavailable", "error");
}

source.addEventListener("input", schedule);
source.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    run();
  }
});
selector.addEventListener("change", loadExample);
element("reset").addEventListener("click", loadExample);
for (const key of optionKeys) element(key).addEventListener("change", schedule);
copySourceButton.addEventListener(
  "click",
  () => void copy(source.value, "Markdown copied.", copySourceButton, "Copied"),
);
copyOutput.addEventListener("click", () => {
  if (!result?.table) return;
  void copy(
    view === "model" ? formattedModel() : (result.written ?? ""),
    "Output copied.",
    copyOutput,
    "Copied",
  );
});
apply.addEventListener("click", () => {
  if (!result?.table || result.written === null) return;
  source.value = applyWritten(currentSource, result);
  schedule();
  source.focus();
});
shareButton.addEventListener("click", async () => {
  try {
    const url = new URL(location.href);
    url.hash = encodeState({ source: source.value, options: options() });
    history.replaceState(null, "", url);
    await copy(url.href, "Share link copied.", shareButton, "Link copied");
  } catch (error) {
    setNotice(error instanceof Error ? error.message : "Could not create a share link.", "error");
  }
});
themeToggle.addEventListener("click", toggleTheme);
copyInstallButton.addEventListener(
  "click",
  () =>
    void copy(
      installCommand.textContent ?? "bun add multimd-table",
      "Install command copied.",
      copyInstallButton,
    ),
);
for (const tab of installTabs) {
  tab.addEventListener("click", () => {
    for (const item of installTabs) item.setAttribute("aria-checked", String(item === tab));
    installCommand.textContent = tab.dataset.cmd ?? "bun add multimd-table";
  });
}
window.addEventListener("storage", (event) => {
  if (event.key === THEME_KEY || event.key === null) applyTheme(readStoredTheme());
});

function selectTab(tab: HTMLButtonElement) {
  view = tab.dataset.view!;
  for (const item of tabs) {
    const selected = item === tab;
    item.setAttribute("aria-selected", String(selected));
    item.tabIndex = selected ? 0 : -1;
    element(item.getAttribute("aria-controls")!).hidden = !selected;
  }
  syncModelView();
  updateActions();
}
for (const tab of tabs) tab.addEventListener("click", () => selectTab(tab));
element("output-tabs").addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  selectTab(tabs[next]!);
  tabs[next]!.focus();
});
window.addEventListener("hashchange", () => {
  if (loadShared()) schedule();
});
