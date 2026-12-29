// The setup page. Plain JavaScript; the only libraries are the preview's, in vendor/.
// Every screen is a function that returns DOM; show() renders one and remembers it for
// the Back button. The workspace's screens are in workspace.js.
"use strict";

const TOKEN = document.querySelector('meta[name="bmid-token"]').content;
const root = document.getElementById("app");
// unsaved: set by a screen with work not saved yet; asked before leaving it.
const S = { state: null, system: null, localModel: null, history: [], unsaved: null };

// --- helpers ---------------------------------------------------------------------

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "X-BMID-Token": TOKEN, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch (_) { /* not JSON */ }
  if (!res.ok) throw new Error(t(data.error) || t("Request failed ({status})", { status: res.status }));
  return data;
}

// Follow a background job (install, download, speed test) until it ends.
async function follow(job, onUpdate) {
  while (job.status === "running") {
    onUpdate(job);
    await sleep(700);
    job = await api(`/api/jobs/${job.id}`);
    job.message = t(job.message);
  }
  onUpdate(job);
  if (job.status === "failed") throw new Error(t(job.error));
  return job.result;
}

const automatic = () => S.state.settings.help_level === "automatic";
const provider = (id) => S.state.providers.find((p) => p.id === id);
const keyProviders = () => S.state.providers.filter((p) => p.needs_key && p.key_url);
const gb = (bytes) => (bytes / 1e9).toFixed(2);
// A key set in an environment variable wins over the password vault.
const fromEnvironment = (p) => Boolean(p.key_source) && p.key_source !== "password store";
const money = (usd) => (usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`);

// --- colours: the system's, or light or dark, from the header's button ----------------------

const THEMES = ["auto", "light", "dark"];
const THEME_LABELS = { auto: "◐ {label}", light: "☀ {label}", dark: "☾ {label}" };
const THEME_NAMES = { auto: "Auto", light: "Light", dark: "Dark" };
const THEME_HELP = { auto: "Colours follow your system", light: "Light colours", dark: "Dark colours" };

function applyTheme(theme) {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  const button = document.getElementById("nav-theme");
  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  const shown = THEME_LABELS[theme] ? theme : "auto";
  button.textContent = t(THEME_LABELS[shown], { label: t(THEME_NAMES[shown]) });
  button.title = t("{now}. Click for: {next}.", { now: t(THEME_HELP[shown]), next: t(THEME_HELP[next]).toLowerCase() });
  button.setAttribute("aria-label", button.title);
}

// LlamaGame's record (files collected, best score) lives in the settings, so it carries
// from one launch to the next. Saved a moment after the last change, not on every file.
let recordToKeep = null;
let recordTimer = null;
function keepGameRecord(record) {
  recordToKeep = { ...recordToKeep, ...record };
  clearTimeout(recordTimer);
  recordTimer = setTimeout(saveGameRecord, 800);
}
async function saveGameRecord() {
  clearTimeout(recordTimer);
  if (!recordToKeep) return;
  const record = recordToKeep;
  recordToKeep = null;
  try { await save(record); } catch (_) { /* the next change tries again */ }
}

// Every wait has the llama running beside it (off with the "While you wait" setting).
// options: Game.runner's, as { bonus: "pdf" } for a wait on a PDF.
function waitLlama(text, options) {
  return S.state && S.state.settings.offer_game === false ? null : Game.runner(text, options);
}

// The llama after `anchor` while work() runs: from 300 ms in, since a shorter wait has
// nothing to show, and gone when it ends.
async function withLlama(anchor, text, work, options) {
  let llama = null;
  const later = setTimeout(() => {
    llama = anchor.isConnected ? waitLlama(text, options) : null;
    if (llama) anchor.after(llama);
  }, 300);
  try { return await work(); } finally { clearTimeout(later); if (llama) llama.remove(); }
}

// --- games: one switch in the header turns every game on or off --------------------------
// The same setting as Settings > While you wait (offer_game). Off: no llama in any wait,
// no LlamaGame button, and whatever game is on the page now goes away at once.

function applyGames(on) {
  const button = document.getElementById("nav-games");
  button.textContent = t(on ? "Games: on" : "Games: off");
  button.title = t(on ? "The llama in every wait, and LlamaGame. Click to turn all games off."
                      : "All games are off. Click to turn them back on.");
  button.setAttribute("aria-pressed", on ? "true" : "false");
  button.setAttribute("aria-label", button.title);
  document.getElementById("nav-play").hidden = !on;
  if (!on) {
    if (Game.isOpen()) Game.close();
    for (const node of document.querySelectorAll(".runner-box")) node.remove();
  }
}

// The header's texts are in index.html, in English: set in the page's language here.
function applyLanguage() {
  setLanguage(pickLanguage(S.state.settings.language));
  const labels = { "nav-library": "Your files", "nav-play": "LlamaGame", "nav-settings": "Settings",
                   "nav-quit": "Quit" };
  for (const [id, text] of Object.entries(labels)) document.getElementById(id).textContent = t(text);
  const other = LANG === "es" ? "en" : "es";
  const button = document.getElementById("nav-lang");
  button.hidden = false;
  button.textContent = LANGUAGES[other];
  button.lang = other;
  button.title = other === "es" ? "Ver esta página en español" : "Show this page in English";
}

async function refresh() {
  S.state = await api("/api/state");
  applyLanguage();
  applyTheme(S.state.settings.theme);
  applyGames(S.state.settings.offer_game !== false);
  Game.setRecord(S.state.settings);
  document.getElementById("nav-settings").hidden = !S.state.settings.setup_done;
  document.getElementById("nav-library").hidden = !S.state.settings.setup_done;
}

async function save(changes) {
  const out = await api("/api/settings", changes);
  S.state.settings = out.settings;
}

// --- screen plumbing -----------------------------------------------------------------

const screens = {};

// What a slow screen is waiting for, shown under the llama once the loading screen is up.
let loadingText = "";
function loadingNote(text) {
  loadingText = text;
  const note = document.getElementById("loading-note");
  if (note) note.textContent = text;
}

async function render(name, args) {
  root.classList.toggle("wide", Boolean(screens[name].wide));
  const waiting = h("p", { class: "loading", text: t("Loading...") });
  root.replaceChildren(waiting);
  loadingText = "";
  // Most screens are ready at once. One that takes longer (a file opening beside its
  // review) gets the llama running while it loads, so a short wait has something to see.
  const slow = setTimeout(() => {
    if (!waiting.isConnected) return;
    const text = t(name === "doc" || name === "review" ? "Opening your file" : "Loading");
    waiting.replaceWith(h("div", { class: "loading" },
      h("p", { id: "loading-note", class: "loading-note", text: loadingText }), waitLlama(text)));
  }, 300);
  try {
    const node = await screens[name](...args);
    clearTimeout(slow);
    // A screen can also ask for the full width itself, for one layout and not another.
    root.classList.toggle("wide", Boolean(screens[name].wide) || node.dataset.wide === "1");
    root.replaceChildren(node);
    const heading = root.querySelector("h1");
    if (heading) { heading.tabIndex = -1; heading.focus(); }
  } catch (err) {
    clearTimeout(slow);
    root.replaceChildren(card(t("Something went wrong"), null,
      h("p", { class: "error", text: err.message }),
      h("div", { class: "actions" },
        h("button", { type: "button", onclick: () => render(name, args) }, t("Try again")),
        backButton())));
  }
}

function mayLeave() {
  if (S.unsaved && S.unsaved() && !confirm(t("This page has changes you have not saved. Leave without saving them?"))) return false;
  S.unsaved = null;
  return true;
}
function show(name, ...args) {
  if (!mayLeave()) return undefined;
  S.history.push([name, args]);
  return render(name, args);
}
function replace(name, ...args) { S.history[S.history.length - 1] = [name, args]; return render(name, args); }
function back() {
  if (!mayLeave()) return undefined;
  if (S.history.length > 1) S.history.pop();
  const [name, args] = S.history[S.history.length - 1];
  return render(name, args);
}
function backButton() {
  return S.history.length > 1 ? h("button", { type: "button", class: "link", onclick: back }, t("Back")) : null;
}

function card(title, intro, ...body) {
  return h("section", { class: "card" },
    h("h1", { text: title }),
    intro ? h("p", { class: "intro", text: intro }) : null,
    ...body);
}

// Shown in "assisted" mode only: "automatic" keeps screens short.
function explain(text) { return automatic() ? null : h("p", { class: "explain", text }); }

function choices(list) {
  return h("div", { class: "choices" }, list.map((c) =>
    h("button", { type: "button", class: "choice" + (c.recommended ? " recommended" : ""), onclick: c.onclick },
      h("strong", { text: c.label }),
      c.detail ? h("span", { text: c.detail }) : null,
      c.recommended ? h("em", { text: t("Recommended") }) : null)));
}

function actions(...buttons) { return h("div", { class: "actions" }, ...buttons, backButton()); }

function providerSelect(selected, onchange) {
  const select = h("select", { id: "provider", onchange: () => onchange(select.value) },
    keyProviders().map((p) => h("option", { value: p.id, selected: p.id === selected }, t(p.name))));
  return select;
}

// --- the questions ------------------------------------------------------------------

screens.welcome = () => card(t("Welcome to BetterMarkItDown"),
  t("Turns PDFs, Word and PowerPoint files into Markdown, including what is in their pictures."),
  h("div", { class: "notice" },
    h("p", {}, h("strong", { text: t("Why did a browser open?") + " " }),
      t("This page is how BetterMarkItDown shows its controls. It runs only on this computer: it is " +
      "not a website, and nothing on it is sent anywhere.")),
    h("p", {}, h("strong", { text: t("Internet:") + " " }),
      t("needed during setup, and whenever you use an online AI service. With a model on this " +
      "computer, it works offline once setup is done."))),
  h("div", { class: "actions" },
    h("button", { type: "button", class: "primary", onclick: () => show("audience") },
      t(S.state.settings.setup_done ? "Run setup again" : "Start setup")),
    S.state.settings.setup_done
      ? h("button", { type: "button", onclick: () => show("settings") }, t("Go to settings")) : null));

screens.audience = () => card(t("Who will use BetterMarkItDown?"), null,
  explain(t("This decides what the last step sets up. You can change it later.")),
  choices([
    { label: t("Me, in this browser"), detail: t("Add files, convert them, check and edit the result."),
      onclick: async () => { await save({ audience: "human" }); show("help"); } },
    { label: t("An AI agent"), detail: t("Claude Code, Codex, Gemini CLI or another agent will run it for you."),
      onclick: async () => { await save({ audience: "agent", help_level: "assisted" }); show("haskey"); } },
    { label: t("Both"), detail: t("You in the browser, and an agent from the command line."),
      onclick: async () => { await save({ audience: "both" }); show("help"); } },
  ]),
  actions());

screens.help = () => card(t("How much help would you like?"), null,
  choices([
    { label: t("Assisted"), detail: t("Explain each choice and let me decide."),
      onclick: async () => { await save({ help_level: "assisted" }); show("haskey"); } },
    { label: t("Automatic"), detail: t("Pick the recommended option at each step. Only ask before installing, downloading or spending."),
      onclick: async () => { await save({ help_level: "automatic" }); show("haskey"); } },
  ]),
  actions());

screens.haskey = () => card(t("Do you have an API key from an AI company?"), null,
  h("p", { class: "notice", text:
    t("A ChatGPT Plus, Claude Pro or Gemini subscription is not an API key: each company bills " +
    "its API separately, on its developer website.") }),
  choices([
    { label: t("Yes"), detail: t("I have a key, or an account on a developer website."), onclick: () => show("knows") },
    { label: t("No"), detail: t("Show me the free ways to start."), onclick: () => show("nokey") },
  ]),
  actions());

screens.knows = () => card(t("Are you familiar with API keys?"), null,
  choices([
    { label: t("Yes"), detail: t("I have my key ready to paste."), onclick: () => show("keyform") },
    { label: t("No"), detail: t("Show me where to get it, step by step."), onclick: () => show("keyguide") },
  ]),
  actions());

screens.nokey = () => card(t("No problem. There are two free ways to start"), null,
  explain(t("You can add a paid service later from Settings.")),
  choices([
    { label: t("Get a free Gemini key"), recommended: true,
      detail: t("Fast, and good with graphs and maths. The free tier has daily limits, and Google may use " +
              "free-tier documents to improve its products."),
      onclick: () => show("keyguide", "gemini") },
    { label: t("Use a model on this computer"),
      detail: t("Private and offline, but slower, and weaker on graphs. The next step finds a model that " +
              "fits this computer."),
      onclick: () => show("localcheck") },
  ]),
  actions());

screens.keyguide = (pid) => {
  const p = provider(pid || "gemini");
  return card(t("Get an API key: {name}", { name: t(p.name) }), null,
    h("label", { for: "provider", text: t("Company") }),
    providerSelect(p.id, (id) => replace("keyguide", id)),
    h("ol", {}, p.key_steps.map((step) => h("li", { text: t(step) }))),
    h("p", {}, h("a", { href: p.key_url, target: "_blank", rel: "noopener noreferrer" },
      t("Open the {name} key page", { name: t(p.name) })), " " + t("(opens in a new tab).")),
    explain(t("Keep the key private, like a password. Anyone with it can spend on your account.")),
    actions(h("button", { type: "button", class: "primary", onclick: () => show("keyform", p.id) },
      t("I have my key"))));
};

// A key's tier is the person's word: the tool cannot tell, and a run on a free key shows as free.
function tierSelect(p, selected, onchange) {
  if (!p.free_tier) return null;
  const select = h("select", { "aria-label": t("What kind of key is this?"), onchange: () => onchange(select.value) },
    [["", "Not sure yet"], ["free", "Free"], ["paid", "Paid"]]
      .map(([v, label]) => h("option", { value: v, selected: selected === v }, t(label))));
  return select;
}

// keyform(provider): replace the key in use. keyform(provider, "add"): add another by name.
// keyform(provider, "replace", name): replace that one.
screens.keyform = (pid, mode, target) => {
  const p = provider(pid || "gemini");
  const adding = mode === "add";
  const replaced = p.keys.find((k) => k.name === target) || p.keys.find((k) => k.active);
  const naming = adding || !p.keys.length;
  const nameInput = naming ? h("input", { id: "key-name", maxlength: "30", autocomplete: "off", spellcheck: "false",
    value: adding ? "" : t("Main") }) : null;
  let tier = adding || !replaced ? "" : replaced.tier;
  const tierInput = tierSelect(p, tier, (value) => { tier = value; });
  const input = h("input", { type: "password", id: "key", autocomplete: "off", spellcheck: "false" });
  const status = h("p", { role: "status" });
  const submit = h("button", { type: "button", class: "primary" }, t("Check and save"));
  submit.addEventListener("click", async () => {
    submit.disabled = true;
    status.className = "";
    status.textContent = t("Checking the key with a free request...");
    try {
      const name = naming ? nameInput.value.trim() : replaced && replaced.name;
      const out = await withLlama(status, t("Checking the key"), () => api("/api/key", { provider: p.id, key: input.value,
        ...(name ? { name } : {}), ...(p.free_tier ? { tier } : {}) }));
      input.value = "";
      await refresh();
      if (adding) replace("settings");
      else show("keydone", p.id, out.hint);
    } catch (err) {
      status.className = "error";
      status.textContent = err.message;
      submit.disabled = false;
    }
  });
  return card(t("Add your API key"), null,
    mode ? null : h("label", { for: "provider", text: t("Company") }),
    mode ? null : providerSelect(p.id, (id) => replace("keyform", id)),
    !p.ready ? h("p", { class: "warn", text: t("{name} needs an add-on that is not installed yet.", { name: t(p.name) }) }) : null,
    naming ? h("label", { for: "key-name", text: t("A name for this key") }) : null, nameInput,
    h("label", { for: "key", text: t("Key") }), input,
    tierInput ? h("label", { text: t("What kind of key is this?") }, tierInput) : null,
    tierInput ? h("p", { class: "explain", text: t("The tool cannot tell by itself. A free key's runs show as free; on the free tier, " +
        "{name} may use your documents to improve its products.", { name: t(p.name) }) }) : null,
    fromEnvironment(p)
      ? h("p", { class: "warn", text: t("A key is already set in the {variable} environment variable, " +
          "and it takes precedence over a key saved here. Change or remove that variable to use this one.", { variable: p.key_source }) })
      : adding ? h("p", { class: "explain", text: t("This adds a key. The one in use stays in use until you switch in Settings.") })
      : replaced ? h("p", { class: "explain", text: t("{name} is already saved ({hint}); saving replaces it.", { name: replaced.name, hint: replaced.hint }) }) : null,
    explain(t("The key is checked with a free request, then kept in this computer's password vault. " +
            "It is never shown in full again.")),
    status,
    actions(submit, h("button", { type: "button", class: "link", onclick: () => show("keyguide", p.id) },
      t("Where do I get one?"))));
};

screens.keydone = (pid, hint) => {
  const p = provider(pid);
  return card(t("Key saved for {name}", { name: t(p.name) }), t("{hint} is in this computer's password vault.", { hint }),
    h("p", { text: t("What would you like to use?") }),
    choices([
      { label: t("Use {name}", { name: t(p.name) }), recommended: true, detail: t(p.summary), onclick: () => show("pickmodel", p.id) },
      { label: t("Set up a model on this computer instead"),
        detail: t("Private and offline, but slower. Your key stays saved for later."),
        onclick: () => show("localcheck") },
    ]),
    actions());
};

screens.pickmodel = async (pid) => {
  const p = provider(pid);
  let picker;
  let selected = () => "";
  if (p.models.length) {
    picker = h("div", { class: "options" }, p.models.map((m) =>
      h("label", { class: "option" },
        h("input", { type: "radio", name: "model", value: m.id, checked: m.id === p.default_model }),
        h("span", { class: "name", text: m.id + (m.id === p.default_model ? "  " + t("(suggested)") : "") }),
        h("span", { class: "meta", text: t("about {cost} a page (rough), ${price_in} / ${price_out} per million tokens",
          { cost: money(m.per_page), price_in: m.price_in, price_out: m.price_out }) }),
        m.note ? h("span", { class: "note", text: t(m.note) }) : null)));
    selected = () => (picker.querySelector("input:checked") || {}).value || "";
  } else {
    const live = await api(`/api/models?provider=${encodeURIComponent(pid)}`);
    picker = h("select", { id: "model" }, live.models.map((m) => h("option", { value: m }, m)));
    selected = () => picker.value;
  }
  const status = h("p", { role: "status" });
  return card(t("Choose a model: {name}", { name: t(p.name) }), t(p.summary),
    p.models.length ? null : h("label", { for: "model", text: t("Model (pick one that accepts images)") }),
    picker,
    explain(t("Prices are the company's list prices; pages full of pictures cost more. You can switch " +
            "models any time in Settings.")),
    status,
    actions(h("button", { type: "button", class: "primary", onclick: async () => {
      const model = selected();
      if (!model) { status.className = "error"; status.textContent = t("Choose a model first."); return; }
      await save({ provider: p.id, model });
      finish();
    } }, t("Use this model"))));
};

// --- a model on this computer ---------------------------------------------------------

screens.localcheck = async () => {
  S.system = await api("/api/system");
  const { system, recommendation: rec, ollama } = S.system;
  const graphics = system.gpus.length
    ? system.gpus.map((g) => g.integrated ? t("{name} (built-in, borrows main memory)", { name: g.name })
      : t("{name} ({gb} GB of its own)", { name: g.name, gb: g.dedicated_gb })).join(", ")
    : t("none found");
  const facts = h("table", { class: "facts" },
    [["Processor", system.cpu || t("unknown")], ["Memory", `${system.ram_gb} GB`], ["Graphics", graphics],
     ["Free disk", `${system.disk_free_gb} GB`], ["Ollama", ollama.running ? t("running ({version})", { version: ollama.running })
       : t(ollama.program ? "installed, not running" : "not installed yet")]]
      .map(([k, v]) => h("tr", {}, h("th", { text: t(k) }), h("td", { text: v }))));

  if (!rec.model) {
    return card(t("This computer is too small for a local model"), null, facts,
      rec.reasons.map((r) => h("p", { text: t(r) })),
      actions(h("button", { type: "button", class: "primary", onclick: () => show("keyguide", "gemini") },
        t("Get a free Gemini key"))));
  }

  const options = h("div", { class: "options" }, rec.options.map((o) =>
    h("label", { class: "option" + (o.fits ? "" : " disabled") },
      h("input", { type: "radio", name: "local", value: o.model.tag, disabled: !o.fits,
                   checked: o.model.tag === rec.model.tag }),
      h("span", { class: "name", text: `${o.model.name}, ${o.model.download_gb} GB` +
        (o.model.tag === rec.model.tag ? "  " + t("(suggested)") : "") + (o.fits ? "" : "  " + t("(too big for this computer)")) }),
      h("span", { class: "meta", text: t("Good at: {what}", { what: t(o.model.good_at) }) }),
      h("span", { class: "note", text: t("Limits: {what}", { what: t(o.model.limits) }) }))));
  const list = automatic() ? h("details", {}, h("summary", { text: t("See all options") }), options) : options;

  return card(t("A model for this computer"), null, facts,
    h("h2", { text: t("Suggested: {name}, running on the {where}", { name: rec.model.name, where: t(rec.runs_on) }) }),
    rec.reasons.map((r) => h("p", { text: t(r) })),
    rec.warnings.map((w) => h("p", { class: "warn", text: t(w) })),
    h("h2", { text: t("You choose") }), list,
    actions(h("button", { type: "button", class: "primary", onclick: () => {
      S.localModel = (options.querySelector("input:checked") || {}).value || rec.model.tag;
      show("localinstall");
    } }, t("Continue"))));
};

// Hidden until start(), which shows it with the llama running under it; stop() ends that.
function progressArea(waiting) {
  const bar = h("progress", { max: 1 });
  bar.removeAttribute("value");               // no value: an "in progress" stripe
  const text = h("p", { class: "explain", role: "status" });
  const node = h("div", { hidden: true }, bar, text);
  let llama = null;
  return {
    node, bar, text,
    start() {
      node.hidden = false;
      if (!llama) { llama = waitLlama(waiting); if (llama) node.append(llama); }
    },
    stop() { if (llama) llama.remove(); llama = null; },
  };
}

screens.localinstall = () => {
  const o = S.system.ollama;
  if (o.running) return screens.localpull();
  const progress = progressArea(t(o.program ? "Starting Ollama" : "Installing Ollama"));
  const go = h("button", { type: "button", class: "primary" }, t(o.program ? "Start Ollama" : "Install Ollama"));
  go.addEventListener("click", async () => {
    go.disabled = true;
    progress.start();
    try {
      const job = await api("/api/local/install", {});
      await follow(job, (j) => { progress.text.textContent = j.message; });
      S.system = await api("/api/system");
      show("localpull");
    } catch (err) {
      progress.stop();
      progress.text.className = "error";
      progress.text.textContent = err.message;
      go.disabled = false;
    }
  });
  const manual = !o.program && !o.can_install;
  return card(t(o.program ? "Start Ollama" : "Install Ollama"),
    t("Ollama is the free program that runs AI models on this computer."),
    manual
      ? h("p", {}, t("Install it from") + " ", h("a", { href: "https://ollama.com/download", target: "_blank", rel: "noopener noreferrer" }, "ollama.com/download"),
          t(", then press Check again."))
      : explain(t("It comes from Ollama's official package (about 1 GB). Windows may ask for permission.")),
    progress.node,
    manual
      ? actions(h("button", { type: "button", class: "primary", onclick: () => replace("localcheck") }, t("Check again")))
      : actions(go));
};

screens.localpull = () => {
  const model = S.system.catalog.find((m) => m.tag === S.localModel);
  if (S.system.ollama.models.includes(model.tag)) return screens.localtest();
  const progress = progressArea(t("Downloading {name}", { name: model.name }));
  const go = h("button", { type: "button", class: "primary" }, t("Download {name}", { name: model.name }));
  go.addEventListener("click", async () => {
    go.disabled = true;
    progress.start();
    try {
      const job = await api("/api/local/pull", { model: model.tag });
      await follow(job, (j) => {
        if (j.total) {
          progress.bar.max = j.total;
          progress.bar.value = j.done;
          progress.text.textContent = t("{done} of {total} GB", { done: gb(j.done), total: gb(j.total) });
        } else {
          progress.text.textContent = j.message;
        }
      });
      show("localtest");
    } catch (err) {
      progress.stop();
      progress.text.className = "error";
      progress.text.textContent = err.message;
      go.disabled = false;
    }
  });
  return card(t("Download {name}", { name: model.name }), t("{gb} GB, once.", { gb: model.download_gb }),
    explain(t("On a slow connection this takes a while. You can keep using your computer, and if it " +
            "stops, pressing Download again continues where it left off.")),
    progress.node, actions(go));
};

screens.localtest = () => {
  const model = S.system.catalog.find((m) => m.tag === S.localModel);
  const progress = progressArea(t("Speed test"));
  const result = h("div");
  const go = h("button", { type: "button", class: "primary" }, t("Run the speed test"));
  const done = h("button", { type: "button", class: "primary", hidden: true }, t("Finish"));
  done.addEventListener("click", finish);
  const run = async () => {
    go.disabled = true;
    progress.start();
    try {
      const job = await api("/api/local/test", { model: model.tag });
      const r = await follow(job, (j) => { progress.text.textContent = j.message; });
      progress.stop();
      progress.node.hidden = true;
      result.replaceChildren(
        h("p", { class: r.read_ok ? "ok" : "warn", text: t(r.read_ok ? "It read the test page correctly." : "It did not read the test page correctly: check its output on your own files.") }),
        h("p", { text: t(r.verdict) }),
        h("p", { class: "explain", text: t("Loading took {seconds} s (once per session).", { seconds: r.load_seconds }) }));
      await save({ provider: "ollama", model: model.tag });
      go.hidden = true;
      done.hidden = false;
    } catch (err) {
      progress.stop();
      progress.text.className = "error";
      progress.text.textContent = err.message;
      go.disabled = false;
    }
  };
  go.addEventListener("click", run);
  if (automatic()) setTimeout(run, 0);
  return card(t("Speed test"), t("One made-up page, to see how fast {name} is on this computer.", { name: model.name }),
    explain(t("The first run loads the model into memory, so it takes longer than later pages.")),
    progress.node, result, actions(go, done));
};

// --- the end, and settings ---------------------------------------------------------------

async function finish() {
  await save({ setup_done: true });
  await refresh();
  show("done");
}

function commandLine() {
  return h("pre", { text: `bettermarkitdown "${t("C:\\path\\to\\your file.pdf")}"` });
}

screens.done = async () => {
  await refresh();
  const { audience } = S.state.settings;
  const active = S.state.active;
  const p = provider(active.provider);
  const human = audience !== "agent";
  const agent = audience === "agent" || audience === "both";
  return card(t("You're set up"),
    p ? t("Using {name}.", { name: t(p.name) + (active.model ? ", " + active.model : "") }) : null,
    human ? [
      h("h2", { text: t("Convert a document") }),
      h("p", { text: t("Add files in your library, convert them, and check and edit the result " +
        "beside the original.") }),
      h("div", { class: "actions" },
        h("button", { type: "button", class: "primary", onclick: () => show("library") }, t("Open your library"))),
      explain(t("From a terminal, the same conversion is:")),
      automatic() ? null : commandLine(),
    ] : null,
    agent ? [h("h2", { text: t("For your AI agent") }), await agentPanel()] : null,
    h("div", { class: "actions" },
      h("button", { type: "button", onclick: () => show("settings") }, t("Settings")),
      h("button", { type: "button", onclick: quit }, t("Quit"))));
};

screens.settings = async () => {
  await refresh();
  const active = S.state.active;
  const keyRow = (p, k) => h("div", { class: "saved-key" },
    h("span", {}, h("strong", { text: k.name }), ` (${k.hint})`, k.active ? " - " + t("in use") : ""),
    tierSelect(p, k.tier, async (tier) => {
      await api("/api/key/tier", { provider: p.id, name: k.name, tier });
      replace("settings");
    }),
    k.active ? null : h("button", { type: "button", class: "link", onclick: async () => {
      await api("/api/key/use", { provider: p.id, name: k.name });
      replace("settings");
    } }, t("Use this key")),
    h("button", { type: "button", class: "link", onclick: () => show("keyform", p.id, "replace", k.name) }, t("Replace")),
    h("button", { type: "button", class: "link", onclick: async () => {
      await api("/api/key/forget", { provider: p.id, name: k.name });
      replace("settings");
    } }, t("Forget")),
    k.active ? null : h("p", { class: "explain", text: t(`${k.note[0].toUpperCase()}${k.note.slice(1)}.`) }));
  const rows = S.state.providers.map((p) => {
    const ready = !p.needs_key || p.key_source;
    const listed = p.keys.length && !fromEnvironment(p);
    return h("tr", {},
      h("td", {}, h("strong", { text: t(p.name) })),
      h("td", { text: p.id === "custom" ? t("set it up from the command line, with --base-url")
        : !p.needs_key ? t("no key needed")
        : fromEnvironment(p) ? t("key set in the {variable} environment variable (change it there)", { variable: p.key_source })
        : listed ? "" : t("no key") }, listed ? [
        p.keys.some((k) => k.active) ? null : h("p", { class: "warn", text: t("No key is in use. Choose one.") }),
        ...p.keys.map((k) => keyRow(p, k))] : null),
      h("td", {},
        p.needs_key && p.key_url && !fromEnvironment(p) ? h("button", { type: "button", class: "link", onclick: () => (p.keys.length ? show("keyform", p.id, "add") : show("keyform", p.id)) }, t(p.keys.length ? "Add another key" : "Add key")) : null,
        ready && p.id !== "custom" ? h("button", { type: "button", class: "link", onclick: () => p.local ? show("localcheck") : show("pickmodel", p.id) },
          t(active.provider === p.id ? "Change model" : "Use")) : null));
  });

  const office = S.state.office;
  const officeLine = t(office.word || office.powerpoint
    ? "Microsoft Office is installed: old .doc and .ppt files will open."
    : office.libreoffice ? "LibreOffice is installed: old .doc and .ppt files will open."
    : "Neither Microsoft Office nor LibreOffice is installed, so old .doc and .ppt files cannot be opened. New .docx, .pptx and PDF files work regardless.");
  const officeStatus = h("p", { role: "status" });
  const installOffice = !office.word && !office.powerpoint && !office.libreoffice && office.can_install_libreoffice
    ? h("button", { type: "button", onclick: async (ev) => {
        ev.target.disabled = true;
        try {
          await withLlama(officeStatus, t("Installing LibreOffice"), async () => {
            const job = await api("/api/office/install", {});
            await follow(job, (j) => { officeStatus.textContent = j.message; });
          });
          replace("settings");
        } catch (err) { officeStatus.className = "error"; officeStatus.textContent = err.message; ev.target.disabled = false; }
      } }, t("Install LibreOffice (free)")) : null;

  const help = h("select", { id: "help", onchange: async () => { await save({ help_level: help.value }); } },
    [["assisted", "Assisted: explain each choice"], ["automatic", "Automatic: recommended choices, ask before installing or spending"]]
      .map(([v, label]) => h("option", { value: v, selected: S.state.settings.help_level === v }, t(label))));

  // "" follows the browser; the header's button switches as well.
  const language = h("select", { id: "language", onchange: async () => {
    await save({ language: language.value });
    applyLanguage();
    replace("settings");
  } },
    [["", t("Same as this browser")], ...Object.entries(LANGUAGES)]
      .map(([v, label]) => h("option", { value: v, selected: (S.state.settings.language || "") === v, lang: v || null }, label)));

  const agentsPart = S.state.settings.audience === "human" ? null
    : [h("h2", { text: t("AI agents") }), await agentPanel()];
  const game = h("input", { type: "checkbox", id: "game", checked: S.state.settings.offer_game,
    onchange: async () => { await save({ offer_game: game.checked }); applyGames(game.checked); } });

  return card(t("Settings"), t("In use: {what}.", { what: (t(provider(active.provider)?.name) || t("nothing yet")) + (active.model ? ", " + active.model : "") }),
    h("h2", { text: t("AI services") }),
    h("table", { class: "keys" }, rows),
    h("h2", { text: t("Old Word and PowerPoint files") }),
    h("p", { text: officeLine }), installOffice, officeStatus,
    h("h2", { text: t("Language") }),
    h("label", { for: "language", text: t("The language of this page") }), language,
    h("p", { class: "explain", text: t("The command line and the notes inside the Markdown stay in English: AI agents read them.") }),
    h("h2", { text: t("Help") }),
    h("label", { for: "help", text: t("How much help the setup gives") }), help,
    agentsPart,
    h("h2", { text: t("While you wait") }),
    h("label", { class: "check" }, game, " " + t("The llama in every wait, and LlamaGame offered during conversions longer than 2 minutes")),
    h("div", { class: "actions" },
      h("button", { type: "button", onclick: () => show("audience") }, t("Run setup again")),
      backButton()));
};

// The skill that teaches AI agents to use this tool: where each agent on this computer
// looks for it, an install button for each (the click is the yes), and how to register
// the MCP server, which is optional.
async function agentPanel() {
  const data = await api("/api/agents");
  const status = h("p", { role: "status" });
  const rows = data.agents.map((a) => {
    const installed = a.folders.some((f) => f.installed);
    const foreign = a.folders.some((f) => f.installed === "");
    const button = h("button", { type: "button", class: "link" },
      t(installed ? "Update the skill" : "Install the skill"));
    const state = h("td", { text: t(a.detected ? (installed ? "found, skill installed" : "found on this computer")
                                             : installed ? "skill installed" : "not found") });
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        const out = await api("/api/agents/install", { agents: [a.id] });
        const skipped = out.results.find((r) => r.result === "skipped");
        status.className = skipped ? "warn" : "ok";
        if (!skipped) { state.textContent = t(a.detected ? "found, skill installed" : "skill installed"); button.textContent = t("Update the skill"); }
        status.textContent = skipped ? `${a.name}: ${t(skipped.why)}.`
          : t("{agent}: {done}. Restart it to pick it up.", { agent: a.name,
            done: out.results.map((r) => t("{result} in {folder}", { result: t(r.result), folder: r.folder })).join("; ") });
      } catch (err) { status.className = "error"; status.textContent = err.message; }
      button.disabled = false;
    });
    return h("tr", {},
      h("td", {}, h("strong", { text: a.name })),
      state,
      h("td", {}, foreign ? h("span", { class: "warn", text: t("another skill has this name") })
                          : a.detected || installed ? button : null));
  });
  const mcp = h("details", {},
    h("summary", { text: t("Also give agents tools directly (MCP, optional)") }),
    h("p", { class: "explain", text: t("Agents that speak the Model Context Protocol can call BetterMarkItDown as " +
      "tools instead of commands. Register it once, with the command shown for your agent:") }),
    data.agents.map((a) => [h("h3", { text: a.name }), h("pre", { text: data.mcp_instructions[a.id] })]));
  return h("div", {},
    h("p", { text: t("A skill is a short guide an AI agent reads to use this tool well: look first, ask " +
      "before spending, check the result against the PDF. It is copied into the folder each agent reads.") }),
    h("table", { class: "keys" }, rows), status,
    h("p", { class: "explain", text: t("Agents can check the setup with:") + " bettermarkitdown setup --json" }),
    mcp);
}

async function quit() {
  await saveGameRecord();
  try { await api("/api/quit", {}); } catch (_) { /* already stopping */ }
  clearInterval(keepAlive);
  root.replaceChildren(card(t("BetterMarkItDown has stopped"), t("You can close this tab. Open it again from its icon, or with:") + " bettermarkitdown app"));
}

// --- start ------------------------------------------------------------------------------

document.getElementById("nav-library").addEventListener("click", () => show("library"));
document.getElementById("nav-settings").addEventListener("click", () => show("settings"));
document.getElementById("nav-theme").addEventListener("click", async () => {
  const theme = THEMES[(THEMES.indexOf(S.state.settings.theme) + 1) % THEMES.length];
  applyTheme(theme);
  S.state.settings.theme = theme;
  try { await save({ theme }); } catch (_) { /* this page keeps it; the next launch may not */ }
});
document.getElementById("nav-games").addEventListener("click", async () => {
  const on = S.state.settings.offer_game === false;
  S.state.settings.offer_game = on;
  applyGames(on);
  const box = document.getElementById("game");      // Settings' checkbox, if it is open
  if (box) box.checked = on;
  try { await save({ offer_game: on }); } catch (_) { /* this page keeps it; the next launch may not */ }
});
window.addEventListener("beforeunload", (ev) => {
  if (S.unsaved && S.unsaved()) { ev.preventDefault(); ev.returnValue = ""; }
});
document.getElementById("nav-quit").addEventListener("click", quit);
// One click to the other language; Settings also offers "same as this browser".
document.getElementById("nav-lang").addEventListener("click", async () => {
  if (!mayLeave()) return;
  const lang = LANG === "es" ? "en" : "es";
  S.state.settings.language = lang;
  applyLanguage();
  applyTheme(S.state.settings.theme);
  applyGames(S.state.settings.offer_game !== false);
  try { await save({ language: lang }); } catch (_) { /* this page keeps it */ }
  const [name, args] = S.history[S.history.length - 1] || ["welcome", []];
  render(name, args);
});
// Tell the server the page is still open; it stops on its own a while after the tab closes.
const keepAlive = setInterval(() => { api("/api/ping").catch(() => {}); }, 20000);

// "#screen=keyguide&arg=openai" opens one screen directly, for screenshots and checks;
// "&arg=" may repeat. Once set up, the page opens on the library.
function startScreen() {
  const params = new URLSearchParams(location.hash.slice(1));
  const name = params.get("screen");
  const home = S.state.settings.setup_done ? "library" : "welcome";
  show(home);
  if (name && name !== home && Object.hasOwn(screens, name)) show(name, ...params.getAll("arg"));
}

refresh().then(startScreen).catch((err) => {
  root.replaceChildren(card(t("BetterMarkItDown could not start"), null, h("p", { class: "error", text: err.message })));
});
