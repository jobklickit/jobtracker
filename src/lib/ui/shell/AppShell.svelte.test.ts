// The app shell: active links, flash messages once, invite sharing, the progress bar.
import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { startRequest } from "../progress.svelte.ts";
import { all, find, html, render } from "../test/render.ts";
import { toast } from "../toast.svelte.ts";
import AppShell from "./AppShell.svelte";
import type { Shell } from "./shell.ts";

const SHELL: Shell = {
  firstName: "Ada",
  isStaff: false,
  openSuggestions: 2,
  inviteUrl: "https://jobklick.it/invite/abc",
  helpUrl: "https://jobklick.it/docs/",
  flash: [],
};

function mountShell(props: { shell?: Partial<Shell>; pathname?: string; search?: string; navigating?: boolean }) {
  const state = $state({
    shell: { ...SHELL, ...props.shell },
    url: { pathname: props.pathname ?? "/", search: props.search ?? "" },
    navigating: props.navigating ?? false,
    pending: null as string | null,
    children: html('<main data-route="/(app)"><h1>Seite</h1></main>'),
  });
  render(AppShell, state);
  return state;
}

const current = () => all('.nav-main a[aria-current="page"]').map((link) => link.textContent);
const toastClasses = () => all(".toast").map((node) => node.className.replace(/\s*svelte-\S+/g, ""));

describe("AppShell", () => {
  afterEach(() => vi.useRealTimers());

  it("main navigation: places, counts, the extension link and the phone's settings cog", () => {
    const style = document.createElement("style");
    // The global stylesheet, read from disk (vitest stubs CSS imports). Without comments: happy-dom's CSS parser
    // takes an apostrophe in a comment for the start of a string.
    style.textContent = ["tokens", "base", "components", "shell"]
      .map((name) => readFileSync(`src/lib/ui/styles/${name}.css`, "utf8"))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    document.head.append(style);
    mountShell({});
    expect(find("nav.navbar").getAttribute("aria-label")).toBe("Hauptnavigation");
    expect(find('a[href="/"][aria-current="page"] .nav-text').textContent).toBe("Start");
    expect(find('a[href="/entdecken"] .nav-count').getAttribute("aria-label")).toBe(
      "2 neue Vorschläge, noch nicht angesehen",
    );
    const ext = find<HTMLAnchorElement>(".nav-ext");
    expect(ext.href).toBe("https://addons.mozilla.org/de/firefox/addon/jobklickit/");
    expect(ext.getAttribute("target")).toBe("_blank");
    expect(ext.querySelector("svg.nav-out")).not.toBeNull();
    expect(all(".nav-count")).toHaveLength(1);
    expect(all(".navbar a").map((link) => link.getAttribute("href"))).toEqual([
      "/",
      "/jobs/new",
      "/",
      "/entdecken",
      "/notizen",
      "/profile",
      "https://addons.mozilla.org/de/firefox/addon/jobklickit/",
      "/settings#invite",
      "/settings",
      "/feedback?seite=%2F",
      "/settings",
    ]);
    expect(find(".nav-new").textContent).toBe("Stelle hinzufügen");
    expect(all(".nav-sec").map((link) => link.textContent)).toEqual([
      "Browser-Erweiterung",
      "Freunde einladen",
      "Einstellungen",
      "Feedback geben",
    ]);
    expect(find(".nav-account").getAttribute("href")).toBe("/settings");
    expect(window.getComputedStyle(find(".navbar")).display).toBe("flex");
    // The page sits inside the shell, followed by the footer.
    expect(find(".has-sidebar > main h1").textContent).toBe("Seite");
    expect(find(".site-footer a:last-child").getAttribute("href")).toBe("/feedback?seite=%2F");
    style.remove();
  });

  it("marks the current place: job pages belong to Start, staff see Admin", () => {
    const state = mountShell({ pathname: "/jobs/42", search: "?doc=8", shell: { isStaff: true, openSuggestions: 0 } });
    expect(current()).toEqual(["Start"]);
    expect(all(".nav-count")).toHaveLength(0);
    expect(find('a[href="/admin"]').textContent).toBe("Admin");
    expect(find(".nav-account").hasAttribute("aria-current")).toBe(false);
    expect(find('a[href^="/feedback"]').getAttribute("href")).toBe("/feedback?seite=%2Fjobs%2F42%3Fdoc%3D8");

    state.url = { pathname: "/jobs/new", search: "" };
    flushSync();
    expect(current()).toEqual(["Stelle hinzufügen"]);

    state.url = { pathname: "/settings", search: "" };
    flushSync();
    expect(current()).toEqual(["Einstellungen"]);
    expect(find(".nav-account").getAttribute("aria-current")).toBe("page");

    // On the feedback page the link is plain and the footer leaves it out.
    state.url = { pathname: "/feedback", search: "?seite=%2F" };
    flushSync();
    expect(current()).toEqual(["Feedback geben"]);
    expect(find(".nav-main a[aria-current]").getAttribute("href")).toBe("/feedback");
    expect(all(".site-footer a").map((link) => link.textContent)).toEqual([
      "Impressum",
      "Datenschutz",
      "Nutzungsbedingungen",
      "Hilfe",
    ]);
  });

  it("collapses to the rail and remembers it", () => {
    mountShell({});
    const button = find("#nav-collapse");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    button.click();
    flushSync();
    expect(document.documentElement.dataset.nav).toBe("rail");
    expect(window.localStorage.getItem("nav")).toBe("rail");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    // Rail: the labels become tooltips.
    expect(find('a[href="/notizen"]').getAttribute("title")).toBe("Notizen");
    button.click();
    flushSync();
    expect(document.documentElement.dataset.nav).toBeUndefined();
    expect(window.localStorage.getItem("nav")).toBe("");
  });

  it("starts as a rail when the pre-paint script set it", () => {
    document.documentElement.dataset.nav = "rail";
    mountShell({});
    expect(find("#nav-collapse").getAttribute("aria-expanded")).toBe("false");
  });

  it("shows flash messages once as text, and a new toast replaces the passing ones", () => {
    const state = mountShell({ shell: { flash: [{ text: "Saved <script>text</script>", kind: "success" }] } });
    expect(all(".toast").map((node) => node.textContent)).toEqual(["Saved <script>text</script>"]);
    expect(document.querySelector("#toasts script")).toBeNull();
    expect(find("#toasts").getAttribute("aria-live")).toBe("polite");

    // The same load data again (a client navigation that keeps the layout data) shows nothing new.
    state.url = { pathname: "/notizen", search: "" };
    flushSync();
    expect(all(".toast")).toHaveLength(1);
    // The next load brings its own messages: appended.
    state.shell = { ...SHELL, flash: [{ text: "Bewerbung angelegt", kind: "info" }] };
    flushSync();
    expect(toastClasses()).toEqual(["toast success", "toast info"]);

    let undone = false;
    toast("First", "success", { label: "Rückgängig", run: () => (undone = true) });
    toast("Second");
    flushSync();
    expect(toastClasses()).toEqual(["toast success sticky", "toast success"]);
    find(".toast button").click();
    flushSync();
    expect(undone).toBe(true);
    expect(all(".toast").map((node) => node.textContent)).toEqual(["Second"]);

    toast("Neue Daten", "info", { label: "Aktualisieren", run: () => {} });
    flushSync();
    expect(all(".toast span").map((node) => node.textContent)).toEqual(["Neue Daten"]); // replaced "Second"
    find('.toast button[aria-label="Meldung schließen"]').click();
    flushSync();
    expect(all(".toast")).toHaveLength(0);
    // A click on the pill folds it away.
    toast("Gespeichert");
    flushSync();
    find(".toast span").click();
    flushSync();
    expect(toastClasses()).toEqual(["toast success leaving"]);
  });

  it("shares the invite link, or copies it with a toast, or follows the link", async () => {
    mountShell({});
    const link = find<HTMLAnchorElement>(".nav-invite");
    const shared = vi.fn(async () => {});
    Object.defineProperty(navigator, "share", { value: shared, configurable: true });
    const click = () => {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      return event;
    };
    expect(click().defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(shared).toHaveBeenCalledOnce());
    expect(shared).toHaveBeenCalledWith({
      title: "jobklick.it",
      text: "Behalte den Überblick über deine Bewerbungen. Hier ist meine Einladung:",
      url: "https://jobklick.it/invite/abc",
    });

    Reflect.deleteProperty(navigator, "share");
    const copied = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText: copied }, configurable: true });
    click();
    await vi.waitFor(() => expect(all(".toast").map((node) => node.textContent)).toEqual(["Einladungslink kopiert"]));
    expect(copied).toHaveBeenCalledWith("https://jobklick.it/invite/abc");
  });

  it("without an invite link, Freunde einladen is a plain link to the settings' invite box", () => {
    mountShell({ shell: { inviteUrl: null } });
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    // happy-dom would navigate; only the default matters here.
    document.addEventListener("click", (clicked) => clicked.preventDefault(), { once: true });
    find(".nav-invite").dispatchEvent(event);
    expect(find(".nav-invite").getAttribute("href")).toBe("/settings#invite");
    expect(all(".toast")).toHaveLength(0);
  });

  it("updates the destination immediately and keeps drafts mounted through slow or cancelled visits", () => {
    vi.useFakeTimers();
    const state = mountShell({});
    const main = find(".has-sidebar > main");
    state.pending = "/notizen";
    flushSync();
    expect(find('a[href="/notizen"]').getAttribute("aria-current")).toBe("page");
    vi.advanceTimersByTime(119);
    flushSync();
    expect(all(".page-loading")).toHaveLength(0);
    vi.advanceTimersByTime(1);
    flushSync();
    expect(find(".page-loading[role=status]").textContent).toContain("Notizen");
    state.pending = "/jobs/123";
    flushSync();
    expect(find(".page-loading").textContent).toContain("Bewerbung");
    state.pending = null;
    flushSync();
    expect(all(".page-loading")).toHaveLength(0);
    expect(find(".has-sidebar > main")).toBe(main);
    expect(find('a[href="/"][aria-current="page"] .nav-text').textContent).toBe("Start");
  });

  it("cancels the placeholder timer on a fast navigation", () => {
    vi.useFakeTimers();
    const state = mountShell({});
    state.pending = "/profile";
    flushSync();
    state.url.pathname = "/profile";
    state.pending = null;
    flushSync();
    vi.advanceTimersByTime(200);
    flushSync();
    expect(all(".page-loading")).toHaveLength(0);
    expect(find('a[href="/profile"]').getAttribute("aria-current")).toBe("page");
  });

  it("shows the progress bar 150 ms after a request or a navigation starts", () => {
    vi.useFakeTimers();
    const state = mountShell({});
    const done = startRequest();
    flushSync();
    vi.advanceTimersByTime(149);
    flushSync();
    expect(document.querySelector("[role=progressbar]")).toBeNull();
    vi.advanceTimersByTime(1);
    flushSync();
    expect(find("[role=progressbar]").getAttribute("aria-label")).toBe("Anfrage läuft");
    done();
    done(); // a second call changes nothing
    flushSync();
    expect(document.querySelector("[role=progressbar]")).toBeNull();

    state.navigating = true;
    flushSync();
    vi.advanceTimersByTime(150);
    flushSync();
    expect(find("[role=progressbar]").getAttribute("aria-label")).toBe("Seite wird geladen");
    state.navigating = false;
    flushSync();
    expect(document.querySelector("[role=progressbar]")).toBeNull();

    // A quick request never shows it.
    startRequest()();
    flushSync();
    vi.advanceTimersByTime(500);
    flushSync();
    expect(document.querySelector("[role=progressbar]")).toBeNull();
  });

  it("disables a native form's buttons once it is sent and enables them again from the page cache", () => {
    vi.useFakeTimers();
    mountShell({});
    const form = document.createElement("form");
    form.innerHTML = "<button>Verbinden</button><button disabled>Aus</button>";
    document.body.append(form);
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    vi.runAllTimers();
    const [send, off] = all<HTMLButtonElement>("button", form);
    expect(send!.disabled).toBe(true);
    window.dispatchEvent(new Event("pageshow"));
    expect(send!.disabled).toBe(false);
    expect(off!.disabled).toBe(true); // was disabled before: stays

    // An enhanced form (default prevented) keeps its buttons.
    const enhanced = new SubmitEvent("submit", { bubbles: true, cancelable: true });
    form.addEventListener("submit", (event) => event.preventDefault(), { once: true });
    form.dispatchEvent(enhanced);
    vi.runAllTimers();
    expect(send!.disabled).toBe(false);
  });
});
