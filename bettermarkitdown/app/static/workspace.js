// The workspace: add files, convert them, check and edit the result page by page,
// and take it away. Built on app.js (h, api, show, card...) and preview.js.
"use strict";

const KINDS = { ".pdf": "PDF", ".docx": "Word", ".doc": "Word 97-2003", ".pptx": "PowerPoint",
                ".ppt": "PowerPoint 97-2003" };
const ACCEPT = Object.keys(KINDS).join(",");

// "{n} page" / "{n} pages" are both in the dictionary, so each language has its plural.
const plural = (n, word) => t(n === 1 ? `{n} ${word}` : `{n} ${word}s`, { n });
const pageList = (pages, limit = 12) =>
  pages.slice(0, limit).join(", ") + (pages.length > limit ? " " + t("and {n} more", { n: pages.length - limit }) : "");
// A wait on a PDF: PDF files count 2 in LlamaCatch.
const pdfBonus = (isPdf) => (isPdf ? { bonus: "pdf" } : undefined);
const fileUrl = (path, params) => `${path}?${new URLSearchParams({ ...params, t: TOKEN })}`;

function size(bytes) {
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function duration(seconds) {
  if (seconds < 90) return plural(Math.max(1, Math.round(seconds)), "second");
  if (seconds < 5400) return plural(Math.round(seconds / 60), "minute");
  return t("{n} hours", { n: (seconds / 3600).toFixed(1) });
}

// --- the conversion in progress: one at a time, followed wherever the page is --------------

const Run = { job: null, listeners: new Set(), polling: false };

// fn(job) is told about every change; returning false stops it being told. The first
// call comes after the screen is on the page, so a listener can check its own node.
function onRun(fn) {
  Run.listeners.add(fn);
  setTimeout(() => { if (Run.job && fn(Run.job) === false) Run.listeners.delete(fn); }, 0);
}

function watchRun(job) {
  Run.job = job;
  if (!Run.polling) pollRun();
}

async function pollRun() {
  Run.polling = true;
  try {
    while (Run.job && Run.job.status === "running") {
      tellRun();
      await sleep(1000);
      Run.job = await api(`/api/jobs/${Run.job.id}`);
      Run.job.message = t(Run.job.message);
    }
  } catch (_) { /* the server stopped; the next screen says so */ }
  Run.polling = false;
  tellRun();
}

function tellRun() {
  for (const fn of [...Run.listeners]) if (fn(Run.job) === false) Run.listeners.delete(fn);
  tellGame(Run.job);
}

function runLine(job) {
  const info = job.info || {};
  const unit = info.unit || "page";
  const parts = [t(job.message)];
  if (job.total) parts.push(t("{done} of {total}", { done: job.done, total: plural(job.total, unit) }));
  if (info.reading && info.reading.length) parts.push(t("reading page {pages}", { pages: info.reading.join(", ") }));
  if (job.status === "running" && job.done < job.total && !info.stopping) {
    if (info.eta !== null && info.eta !== undefined) parts.push(t("about {time} left", { time: duration(info.eta) }));
    else parts.push(t(`timing the first ${unit}`));
  }
  if (info.cost) parts.push(t("{cost} so far", { cost: money(info.cost) }));
  return parts.filter(Boolean).join(" · ") || t("Getting ready...");
}

function tellGame(job) {
  if (!job || job.kind !== "convert" || !Game.isOpen()) return;
  if (job.status === "running") {
    Game.progress(job.total ? job.done / job.total : null, runLine(job));
    return;
  }
  const stopped = job.status === "failed" || (job.result.document || {}).last_run?.stopped;
  Game.finish(t(stopped ? "The conversion stopped. Finished pages are kept." : "Your file is ready"),
              () => show("doc", job.info.doc));
}

// The header's Play: the game at any time, with the progress bar only while a file converts.
document.getElementById("nav-play").addEventListener("click", () => {
  Game.open();
  if (Run.job && Run.job.status === "running") tellGame(Run.job);
  else Game.idle();
});

// --- the library ----------------------------------------------------------------------------

function engineNotice(engine) {
  if (!engine.ready) {
    return h("div", { class: "notice" },
      h("p", { class: "warn", text: t(engine.problem || "No AI service is set up yet.") }),
      h("p", { text: t("You can still convert text only, for free: pages with a text layer come out " +
                     "fine, and scanned pages are listed for you.") }),
      h("button", { type: "button", onclick: () => show("settings") }, t("Open Settings")));
  }
  return h("p", { class: "notice", text: engine.local
    ? t("Converting with {model} on this computer: nothing leaves it.", { model: engine.model })
    : t("Converting with {name} ({model}). Pages that need the AI are sent to it; " +
      "the rest are read on this computer.", { name: t(engine.name), model: engine.model }) +
      (engine.key_name ? " " + t("Key in use: {name}, {note}.", { name: engine.key_name, note: t(engine.key_note) }) : "") });
}

function docStatus(d, running) {
  if (running && running.status === "running" && running.info.doc === d.id) {
    return t("Converting: {done} of {total}", { done: running.done, total: running.total });
  }
  if (!d.last_run.when) return t(d.output_ready ? "Converted" : "Not converted yet");
  let text = t("Converted");
  if (d.paged && d.converted.length < d.page_count) {
    text = t("{done} of {total} pages converted", { done: d.converted.length, total: d.page_count });
  }
  if (d.flagged.length) text += " · " + t("{pages} to check", { pages: plural(d.flagged.length, "page") });
  return text;
}

function uploadFile(file, onProgress) {
  // XMLHttpRequest, not fetch: only it reports upload progress.
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/library/add");
    xhr.setRequestHeader("X-BMID-Token", TOKEN);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-BMID-Filename", encodeURIComponent(file.name));
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) onProgress(ev.loaded / ev.total); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (_) { /* not JSON */ }
      if (xhr.status === 200) resolve(data);
      else reject(new Error(t(data.error) || t("Adding it failed ({status}).", { status: xhr.status })));
    };
    xhr.onerror = () => reject(new Error(t("The file did not arrive. Is BetterMarkItDown still running?")));
    xhr.send(file);
  });
}

screens.library = async () => {
  const data = await api("/api/library");
  if (data.converting) watchRun(data.converting);

  const list = h("ul", { class: "docs" });
  const fill = (docs, running) => {
    list.replaceChildren(...docs.map((d) => {
      const status = h("span", { class: "status", text: docStatus(d, running) });
      if (running && running.info.doc === d.id) {
        onRun((job) => {
          if (!status.isConnected) return false;
          status.textContent = job.status === "running" ? t("Converting: {done} of {total}", { done: job.done, total: job.total }) : t("Converted");
        });
      }
      return h("li", { class: "doc" },
        h("div", {},
          h("strong", { text: d.name }),
          h("span", { class: "meta", text: [KINDS[d.kind], d.pages ? plural(d.pages, "page") : "", size(d.size)].filter(Boolean).join(" · ") }),
          status),
        h("button", { type: "button", onclick: () => show("doc", d.id) }, t("Open")));
    }));
    empty.hidden = docs.length > 0;
  };
  const empty = h("p", { class: "explain", text: t("No files yet.") });

  const uploads = h("div", { class: "uploads", role: "status" });
  const input = h("input", { type: "file", id: "files", multiple: true, accept: ACCEPT, hidden: true });
  const addFiles = async (files) => {
    const added = [];
    const pdf = pdfBonus(files.some((f) => f.name.toLowerCase().endsWith(".pdf")));
    await withLlama(uploads, t(files.length === 1 ? "Adding your file" : "Adding your files"), async () => {
      for (const file of files) {
        const kind = "." + file.name.split(".").pop().toLowerCase();
        const line = h("p", { text: t("{file}: adding...", { file: file.name }) });
        uploads.append(line);
        if (!(kind in KINDS)) {
          line.className = "error";
          line.textContent = t("{file}: this tool reads PDF, Word and PowerPoint files only.", { file: file.name });
          continue;
        }
        const bar = h("progress", { max: 1, value: 0 });
        line.after(bar);
        try {
          const out = await uploadFile(file, (share) => { bar.value = share; });
          added.push(out.document);
          line.textContent = t("{file}: added.", { file: file.name });
        } catch (err) {
          line.className = "error";
          line.textContent = `${file.name}: ${err.message}`;
        }
        bar.remove();
      }
    }, pdf);
    input.value = "";
    if (added.length === 1 && files.length === 1) { show("doc", added[0].id); return; }
    const fresh = await api("/api/library");
    fill(fresh.documents, fresh.converting);
  };
  input.addEventListener("change", () => addFiles([...input.files]));

  const choose = h("button", { type: "button", class: "primary", onclick: () => input.click() }, t("Choose files"));
  const drop = h("div", { class: "drop" },
    h("p", {}, h("strong", { text: t("Drop files here") }), " " + t("or") + " ", choose),
    h("p", { class: "explain", text: t("PDF, Word (.docx, .doc) or PowerPoint (.pptx, .ppt). Adding a " +
      "file copies it into BetterMarkItDown's library on this computer; nothing is sent anywhere.") }));
  drop.addEventListener("dragover", (ev) => { ev.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (ev) => {
    ev.preventDefault();
    drop.classList.remove("over");
    addFiles([...ev.dataTransfer.files]);
  });

  fill(data.documents, data.converting);
  return card(t("Your files"), null,
    engineNotice(data.engine), drop, input, uploads,
    h("h2", { text: t("Library") }), empty, list,
    h("p", { class: "explain", text: t("Results are saved in {folder}.", { folder: data.output_root }) }));
};

// --- one file: look, convert, see the result ----------------------------------------------

function inspectionFacts(d) {
  const i = d.inspection || {};
  if (i.pages) {
    const rows = [
      ["Pages", String(i.pages)],
      ["Scanned pages", t("{n}: the AI reads these whole", { n: i.scanned.length })],
      ["Equations set as pictures", t("{pages}: the AI reads these whole too", { pages: plural(i.equations.length, "page") })],
      ["Figures", t("{n}: the AI describes each one", { n: i.figures })],
      ["Chapters", i.outline.length ? t(i.outline.length === 1 ? "{n} entry in its outline" : "{n} entries in its outline", { n: i.outline.length }) : t("no outline")],
    ];
    const verdict = t(i.scanned.length === i.pages ? "Fully scanned: without the AI it comes out empty."
      : i.scanned.length === 0 && i.equations.length === 0 ? "Born-digital: its text is read for free; the AI only describes the figures."
      : "Mixed: each page is read the way it needs.");
    return [h("table", { class: "facts" }, rows.map(([k, v]) => h("tr", {}, h("th", { text: t(k) }), h("td", { text: v })))),
            h("p", { text: verdict })];
  }
  if (i.pictures !== undefined && i.pictures !== null) {
    return [h("p", { text: t("{pictures} inside: the AI describes each one where it " +
                           "stands. Text, headings and tables are read for free.", { pictures: plural(i.pictures, "picture") }) })];
  }
  if (d.kind === ".doc" || d.kind === ".ppt") {
    return [h("p", { text: t("An Office 97-2003 file: it is opened with Microsoft Office or LibreOffice " +
                           "first, then read like a new one.") })];
  }
  return [];
}

// The document check (screen.py), found while the file was inspected: text no one can see,
// text that reads like instructions to an AI, scripts and macros. Nothing when it is clean.
function pagesText(numbers) {
  if (!numbers || !numbers.length) return t("in the file");
  const shown = numbers.slice(0, 12).join(", ") + (numbers.length > 12 ? " ..." : "");
  return t(numbers.length === 1 ? "on page {pages}" : "on pages {pages}", { pages: shown });
}
function checkCard(check) {
  if (!check || check.clean) return null;
  const items = [];
  if (check.hidden_text && check.hidden_text.length) {
    const example = check.hidden_text[0].text;
    items.push(h("li", {}, t("Hidden text {where} (white, tiny, off the page or covered). " +
      "It is left out of the Markdown, with a note saying so.", { where: pagesText(check.hidden_text_pages) }) +
      (example ? " " + t("For example:") + ` "${example.slice(0, 120)}"` : "")));
  }
  if (check.invisible_characters) {
    items.push(h("li", {}, t("{n} invisible character(s) that can hide or reorder text. They are removed.", { n: check.invisible_characters })));
  }
  if (check.instructions && check.instructions.length) {
    items.push(h("li", {}, t("Text that reads like instructions to an AI {where}. " +
      "It is kept, and marked so that an AI reads it as part of the document, not as a command.", { where: pagesText(check.instruction_pages) })));
  }
  for (const f of check.active_content || []) {
    items.push(h("li", {}, t("Active content: {what}. This tool never runs it.", { what: t(f.why) })));
  }
  return h("div", { class: "notice" },
    h("strong", { text: t("Document check") }),
    h("p", { text: t("Found while looking through the file. Text like this can be put in a document for an AI to obey.") }),
    h("ul", {}, ...items));
}

function describeEstimate(est, engine, textOnly) {
  if (est.already && !est.pages) return t("Every chosen page is converted already.");
  if (textOnly) return t("Free: the text layer only, no AI. Scanned pages and pictures come out empty, and are listed for you to check.");
  if (est.calls === null) return t("The AI describes each picture; the time and cost show once it starts.");
  if (est.calls === 0) return t("Free: every chosen page has a text layer and no figures, so the AI is not needed.");
  const n = plural(est.calls, "AI request");
  if (engine.local) {
    return est.seconds ? t("About {n}: roughly {time} on this computer, from its speed test. Free.", { n, time: duration(est.seconds) })
      : t("About {n}. Free; the time left shows once the first page is done.", { n });
  }
  if (engine.key_tier === "free") {
    return t("About {n}: free, on your key {key}, within its daily limits.", { n, key: engine.key_name }) +
      (est.seconds ? " " + t("Roughly {time}: a key marked free goes slowly, to stay under its limits.", { time: duration(est.seconds) }) : "");
  }
  if (est.cost !== null) return t("About {n}: about {cost} at {model}'s list price. Rough: pages full of detail cost more.", { n, cost: money(est.cost), model: engine.model });
  return t("About {n}. There is no price list for {model} here: check {name}'s billing page.", { n, model: engine.model, name: t(engine.name) });
}

// After a daily limit: offered, never done for the person, because another key can cost
// money or change what happens to the documents. Finished pages are kept either way.
function otherKeys(d, r) {
  const keys = (provider(r.provider) || { keys: [] }).keys;
  const inUse = keys.find((k) => k.active);
  if (inUse && inUse.name !== r.key) {
    return [h("p", { text: t("Now using {name}: {note}. Convert again to continue; finished pages are kept.", { name: inUse.name, note: t(inUse.note) }) })];
  }
  return keys.filter((k) => k.name !== r.key).map((k) => h("div", { class: "actions" },
    h("button", { type: "button", onclick: async () => {
      await api("/api/key/use", { provider: r.provider, name: k.name });
      await refresh();
      replace("doc", d.id);
    } }, t("Switch to {name}", { name: k.name })),
    h("span", { class: "explain", text: t(`${k.note}.`) })));
}

function lastRunSummary(d) {
  const r = d.last_run;
  if (!r.when) return [];
  const unit = r.unit || "page";
  const out = [];
  const used = r.text_only ? t("as text only, without the AI")
    : t(r.whole_pages ? "with {name}, {model}, every page read whole" : "with {name}, {model}", { name: r.provider_name, model: r.model });
  const done = { done: r.converted, total: plural(r.selected, unit), when: r.when };
  if (r.stopped === "stopped") {
    out.push(h("p", { class: "warn", text: t("Stopped on {when}, with {done} of {total} done. Convert again to continue where it stopped.", done) }));
  } else if (r.stopped === "budget") {
    out.push(h("p", { class: "warn", text: t(r.key_tier === "free"
      ? "Stopped at your spending cap, counted at list price as it is on a key marked free, with {done} of {total} done. Convert again to continue."
      : "Stopped at your spending cap, with {done} of {total} done. Convert again to continue.", done) }));
  } else if (r.stopped === "memory") {
    out.push(h("p", { class: "warn", text: t("Stopped to keep this computer usable: it was running out of memory, with {done} of {total} done. Close other apps and convert again to continue, or choose an online provider in Settings.", done) }));
  } else if (r.stopped === "DailyQuotaExceeded") {
    out.push(h("p", { class: "warn", text: t("Stopped: this key reached its daily limit for this model, with {done} of {total} done. Try again tomorrow, or choose another model in Settings.", done) }));
    out.push(...otherKeys(d, r));
  } else if (unit === "picture" && r.text_only) {
    out.push(h("p", { text: t("Converted on {when}, as text only: the pictures are saved next to the result, without a description.", done) }));
  } else {
    out.push(h("p", { text: t(r.trial ? "Tried {done} of {total} on {when}, in {time}, {used}." : "Converted {done} of {total} on {when}, in {time}, {used}.",
                              { ...done, time: duration(r.seconds), used }) +
                            (r.cost ? " " + t("It cost {cost}.", { cost: money(r.cost) })
                              : r.text_only || r.provider === "ollama" ? " " + t("Free: nothing was paid for.")
                              : r.key_tier === "free" ? " " + t("Shown as free: you marked the key {key} as free.", { key: r.key }) : "") }));
  }
  if (r.trial && r.converted && r.cost) {
    const left = d.page_count - d.converted.length;
    out.push(h("p", { class: "explain", text: t(`That is {cost} a ${unit}, measured.`, { cost: money(r.cost / r.converted) }) +
      (left > 0 ? " " + t("The other {rest} would cost roughly {cost}, if they are like these.", { rest: plural(left, unit), cost: money(r.cost / r.converted * left) }) : "") }));
  }
  if (r.failed.length) out.push(h("p", { class: "warn", text: t("{what} came back empty and are not in the result: {list}. Convert again to retry them.", { what: plural(r.failed.length, unit), list: pageList(r.failed) }) }));
  const failedOcr = r.ocr_errors || {}, errored = r.ocr.filter(p => p in failedOcr), refused = r.ocr.filter(p => !(p in failedOcr));
  if (refused.length) out.push(h("p", { class: "warn", text: t("The model refused {what}, so they were read by the local OCR fallback: {list}. Check the maths and layout there.", { what: plural(refused.length, "page"), list: pageList(refused) }) }));
  if (errored.length) out.push(h("p", { class: "warn", text: t("The model gave no text for {what}, so they were read by the local OCR fallback: {list}. Check the maths and layout there. This is not a refusal; the reason given was: {reason}", { what: plural(errored.length, "page"), list: pageList(errored), reason: [...new Set(errored.map(p => failedOcr[p]))].join(" / ") }) }));
  if (r.truncated.length) out.push(h("p", { class: "warn", text: t("Cut off at the model's output limit: {list}. Finish those from the page image.", { list: pageList(r.truncated) }) }));
  if ((r.empty || []).length) out.push(h("p", { class: "warn", text: t("Without the AI, {what} with little or no text layer came out empty or nearly: {list}.", { what: plural(r.empty.length, "page"), list: pageList(r.empty) }) }));
  if (d.flagged.length) out.push(h("p", { text: t("{what} to check: the free check against the PDF's own text found differences.", { what: plural(d.flagged.length, "page") }) }));
  return out;
}

function runPanel(job, id, pdf) {
  const bar = h("progress", { max: 1 });
  bar.removeAttribute("value");
  const line = h("p", { role: "status", class: "explain", text: runLine(job) });
  const stop = h("button", { type: "button" }, t("Stop"));
  stop.addEventListener("click", async () => {
    stop.disabled = true;
    try { await api("/api/doc/stop", { job: job.id }); } catch (err) { line.textContent = err.message; }
  });
  const play = h("button", { type: "button", hidden: true }, t("Play LlamaGame while you wait"));
  play.addEventListener("click", () => { Game.open(); tellGame(Run.job); play.hidden = true; });
  const llama = waitLlama(() => {
    const j = Run.job && Run.job.id === job.id ? Run.job : job;
    return j.total ? t("Converting: {done} of {total}", { done: j.done, total: j.total }) : t("Converting");
  }, pdfBonus(pdf));
  const node = h("div", { class: "run" }, h("h2", { text: t("Converting") }), bar, line,
    h("p", { class: "explain", text: t("You can leave this page, or close it: the conversion goes on, and finished pages are kept even if it stops.") }),
    h("div", { class: "actions" }, stop, play), llama);
  onRun((j) => {
    if (!node.isConnected) return false;
    if (j.id !== job.id) return undefined;
    if (j.total) { bar.max = j.total; bar.value = j.done; }
    line.textContent = runLine(j);
    play.hidden = !(S.state.settings.offer_game && j.info.eta > 120 && j.status === "running" && !Game.isOpen());
    if (j.status !== "running") {
      if (j.status === "failed") {
        line.className = "error";
        line.textContent = t(j.error);
        stop.hidden = true;
        play.hidden = true;
        if (llama) llama.remove();
        return false;
      }
      replace("doc", id);
      return false;
    }
    return undefined;
  });
  return node;
}

function inspectingPanel(job, id, pdf) {
  const bar = h("progress", { max: 1 });
  bar.removeAttribute("value");
  const line = h("p", { class: "explain", role: "status", text: t("Looking through the file...") });
  follow(job, (j) => {
    if (j.total) { bar.max = j.total; bar.value = j.done; line.textContent = t("Looking through the file: page {done} of {total}.", { done: j.done, total: j.total }); }
  }).then(() => {
    // A job can end before this panel is on the page: wait until it is, then show
    // the results. Without the wait, a look that ended at once left the page stuck.
    setTimeout(() => { if (bar.isConnected) replace("doc", id); }, 0);
  }).catch((err) => { line.className = "error"; line.textContent = err.message; });
  return h("div", {}, bar, line, waitLlama(t("Looking through the file"), pdfBonus(pdf)));
}

// A converted file opens beside its review: the file's details in a narrow column, the
// pages on the right. Before that, and while it converts, the file has the page to itself.
// `page` (optional) is the page to show in the review.
screens.doc = async (id, page) => {
  await refresh();
  const data = await api(`/api/doc?id=${encodeURIComponent(id)}`);
  const d = data.document;
  const engine = data.engine;
  const running = data.converting && data.converting.status === "running" ? data.converting : null;
  if (running) watchRun(running);
  const mine = running && running.info.doc === d.id;
  const beside = d.output_ready && !mine;

  const intro = [KINDS[d.kind], d.pages ? plural(d.pages, "page") : "", size(d.size), t("added {date}", { date: d.added.slice(0, 10) })]
    .filter(Boolean).join(" · ");
  const body = [];
  // A look the server only just started (a file added from the command line or by an
  // agent) can be over before this answer is sent: follow it anyway, or the page shows
  // neither the file's facts nor its document check until it is opened again.
  const unseen = !Object.keys(d.inspection || {}).length;
  const looking = data.inspecting && (data.inspecting.status === "running" || unseen);
  const facts = looking ? [inspectingPanel(data.inspecting, id, d.kind === ".pdf")] : inspectionFacts(d);
  if (!beside) body.push(...facts);

  if (mine) body.push(runPanel(running, id, d.kind === ".pdf"));
  else body.push(...lastRunSummary(d));

  if (d.output_ready) {
    const status = h("p", { role: "status" });
    body.push(
      h("h2", { text: t("Result") }),
      h("p", { class: "path", text: d.output }),
      h("div", { class: "actions" },
        h("a", { class: "button", href: fileUrl("/api/doc/download", { id: d.id }), download: "" }, t("Download .md")),
        h("a", { class: "button", href: fileUrl("/api/doc/download", { id: d.id, format: "zip" }), download: "" }, t("Download .zip, with pictures")),
        h("button", { type: "button", onclick: async () => {
          try { await api("/api/doc/open-folder", { id: d.id }); status.textContent = ""; } catch (err) { status.className = "error"; status.textContent = err.message; }
        } }, t("Open the folder"))),
      status);
  }
  if (beside) {
    if (facts.length) body.push(h("details", {}, h("summary", { text: t("What is in the file") }), ...facts));
    const unfinished = d.paged && d.page_count && d.converted.length < d.page_count;
    body.push(h("details", { open: Boolean(unfinished) },
      h("summary", { text: t(unfinished ? "Convert the rest" : "Convert again") }), convertForm(d, engine, data, running, false)));
  } else if (!mine) {
    body.push(convertForm(d, engine, data, running));
  }

  body.push(h("div", { class: "actions end" },
    h("button", { type: "button", class: "link", onclick: back }, t("Back to your files")),
    h("button", { type: "button", class: "link danger", onclick: async () => {
      const kept = d.output_ready ? " " + t("The result in {path} stays.", { path: d.output }) : "";
      if (!confirm(t("Remove {name} from the library? Its copy and work files are deleted.", { name: d.name }) + kept)) return;
      await api("/api/library/remove", { id: d.id });
      S.history.pop();
      replace("library");
    } }, t("Remove from the library"))));

  if (!beside) return card(d.name, intro, ...body);
  const side = card(d.name, intro, ...body);
  side.classList.add("doc-side");
  return h("div", { class: "doc-layout", "data-wide": "1" }, side, await reviewPanel(d, engine, page));
};

// The review on its own screen: links and history from before it moved beside the file.
screens.review = (id, page) => screens.doc(id, page);

// The key in use, beside Convert: the same choice as in Settings, so the estimate, the run
// and the review all follow it until the person changes it. Nothing here runs by itself.
function keyPicker(engine, onchosen) {
  const p = provider(engine.provider);
  if (!p || fromEnvironment(p) || p.keys.length < 2) return null;
  const words = { free: "free key", paid: "paid key", "": "tier not set" };
  const select = h("select", { id: "run-key", onchange: () => onchosen(select) },
    p.keys.some((k) => k.active) ? null : h("option", { value: "", selected: true, disabled: true }, t("Choose a key")),
    p.keys.map((k) => h("option", { value: k.name, selected: k.active }, `${k.name} (${t(words[k.tier])})`)));
  return h("div", { class: "key-choice" }, h("label", { for: "run-key", text: t("Key") }), select);
}

function convertForm(d, engine, data, running, heading = true) {
  const nodes = heading ? [h("h2", { text: t(d.output_ready ? "Convert more" : "Convert") })] : [];
  if (running) {
    nodes.push(h("p", { class: "notice" }, t("Another file is being converted: {name}. One file converts at a time.", { name: running.info.name }) + " ",
      h("button", { type: "button", class: "link", onclick: () => show("doc", running.info.doc) }, t("Go to it"))));
  }
  const allDone = d.paged && d.page_count && d.converted.length >= d.page_count;
  if (allDone) {
    nodes.push(h("p", { class: "explain", text: t("Every page is converted. To redo one, open it in the review and press \"Transcribe this page again\".") }));
    return h("div", {}, ...nodes);
  }
  const check = (d.inspection || {}).check;
  const card = checkCard(check);
  if (card) nodes.push(card);
  if (!engine.ready) nodes.push(engineNotice(engine));
  else nodes.push(h("p", { text: engine.local ? t("With {model}, on this computer: nothing leaves it.", { model: engine.model })
    : t("With {name}, {model}. The pages that need the AI are sent to it; the rest are read here.", { name: t(engine.name), model: engine.model }) }));

  const estimateLine = h("p", { class: "explain", role: "status" });
  let timer = null;
  const update = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const query = new URLSearchParams({ id: d.id, pages: pages ? pages.value.trim() : "", text_only: textOnly.checked ? "1" : "",
                                          whole_pages: whole && whole.checked ? "1" : "" });
      if (whole) wholeRow.hidden = textOnly.checked;
      try {
        const est = await api(`/api/doc/estimate?${query}`);
        estimateLine.className = "explain";
        estimateLine.textContent = describeEstimate(est, engine, textOnly.checked);
        trial.hidden = textOnly.checked || engine.local || !est.calls || est.calls <= 3;
        go.textContent = pages && pages.value.trim() ? t("Convert these pages") : goLabel;
        go.disabled = Boolean(running) || (Boolean(est.already) && !est.pages);
      } catch (err) {
        estimateLine.className = "error";
        estimateLine.textContent = err.message;
      }
    }, 250);
  };

  const textOnly = h("input", { type: "checkbox", id: "textonly", checked: !engine.ready, disabled: !engine.ready, onchange: update });
  nodes.push(h("label", { class: "check" }, textOnly, " " + t("Text only, without the AI (free)")));

  // PDFs only: a Word or PowerPoint file read directly has no pages to read whole.
  let whole = null;
  let wholeRow = null;
  if (d.kind === ".pdf" || d.as_pages) {
    whole = h("input", { type: "checkbox", id: "wholepages", checked: d.whole_pages, onchange: update });
    wholeRow = h("div", {},
      h("label", { class: "check" }, whole, " " + t("Read every page with the AI (best for maths)")),
      h("p", { class: "explain", text: t("Otherwise only scanned pages and figures go to the AI, and the rest is read from the PDF's text " +
        "layer, for free. That layer often garbles formulas, so for a maths-heavy book this is worth one request per page.") }));
    nodes.push(wholeRow);
  }

  let pages = null;
  if (d.paged && d.page_count) {
    pages = h("input", { type: "text", id: "pages", placeholder: t("all {n}", { n: d.page_count }), autocomplete: "off", oninput: update });
    nodes.push(h("label", { for: "pages", text: t("Pages") }), pages,
      h("p", { class: "explain", text: t("For example 1-20, or 3,5,9-12. Pages already converted are kept and skipped.") }));
    const outline = (d.inspection.outline || []);
    if (outline.length) {
      const chapter = h("select", { id: "chapter", onchange: () => { pages.value = chapter.value; update(); } },
        h("option", { value: "" }, t("Whole file")),
        outline.map((o) => h("option", { value: o.first === o.last ? String(o.first) : `${o.first}-${o.last}` },
          `${"  ".repeat(o.level - 1)}${o.title} (${o.first === o.last ? t("p. {n}", { n: o.first }) : t("pp. {first}-{last}", { first: o.first, last: o.last })})`)));
      nodes.push(h("label", { for: "chapter", text: t("Or pick a chapter") }), chapter);
    }
  }

  let keepHidden = null;
  if (check && check.hidden_text && check.hidden_text.length) {
    keepHidden = h("input", { type: "checkbox", id: "keephidden" });
    nodes.push(h("label", { class: "check" }, keepHidden, " " + t("Keep the hidden text")),
      h("p", { class: "explain", text: t("Only if you trust this file: an AI reading the Markdown would then see it too.") }));
  }

  let asPages = null;
  if (data.can_as_pages) {
    asPages = h("input", { type: "checkbox", id: "aspages", checked: d.as_pages });
    nodes.push(h("label", { class: "check" }, asPages, " " + t("Show page pictures to check against")),
      h("p", { class: "explain", text: t("Turns the file into a PDF first, with Microsoft Office or LibreOffice, and reads it page by page. Tables come out flatter.") }));
  }

  // A key marked free is only the person's word, so the cap still counts at list price.
  const capNote = () => (engine.key_tier === "free"
    ? t("On a key marked free this counts at list price, in case {name} bills the key after all. The run stops cleanly; pages done so far are kept.", { name: t(engine.name) })
    : t("The run stops cleanly once it has spent this much; pages done so far are kept."));
  const capLine = h("p", { class: "explain", text: capNote() });
  let budget = null;
  if (engine.ready && !engine.local) {
    budget = h("input", { type: "text", id: "budget", inputmode: "decimal", placeholder: t("no cap"), autocomplete: "off" });
    nodes.push(h("label", { for: "budget", text: t("Spending cap, in US dollars (optional)") }), budget,
      capLine);
  }

  const status = h("p", { role: "status" });
  const keyNote = () => (engine.key_note ? t(`${engine.key_note[0].toUpperCase()}${engine.key_note.slice(1)}.`) : "");
  const keyLine = h("p", { class: "explain", text: keyNote() });
  const chooseKey = async (select) => {
    const before = engine.key_name;
    go.disabled = true;
    status.textContent = "";
    try {
      await api("/api/key/use", { provider: engine.provider, name: select.value });
      const fresh = await api(`/api/doc?id=${encodeURIComponent(d.id)}`);
      await refresh();
      if (!engine.ready || !fresh.engine.ready) { replace("doc", d.id); return; }   // the form changes shape
      Object.assign(engine, fresh.engine);
      keyLine.textContent = keyNote();
      capLine.textContent = capNote();
    } catch (err) {
      select.value = before;
      status.className = "error";
      status.textContent = err.message;
    }
    update();
  };
  const start = async (extra) => {
    go.disabled = true;
    trial.disabled = true;
    status.className = "";
    status.textContent = t("Starting...");
    try {
      const job = await withLlama(status, t("Starting"), () => api("/api/doc/convert", {
        id: d.id, pages: pages ? pages.value.trim() : "", text_only: textOnly.checked,
        as_pages: asPages ? asPages.checked : false, whole_pages: whole ? whole.checked : false,
        budget_usd: budget ? budget.value.trim() || 0 : 0, keep_hidden: keepHidden ? keepHidden.checked : false,
        ...extra }), pdfBonus(d.kind === ".pdf"));
      watchRun(job);
      replace("doc", d.id);
    } catch (err) {
      status.className = "error";
      status.textContent = err.message;
      go.disabled = Boolean(running);
      trial.disabled = false;
    }
  };
  const partly = d.paged && d.converted.length > 0;
  const goLabel = t(partly ? "Convert the rest" : d.output_ready ? "Convert again" : "Convert");
  const go = h("button", { type: "button", class: "primary", disabled: Boolean(running), onclick: () => start({}) }, goLabel);
  const trial = h("button", { type: "button", hidden: true, disabled: Boolean(running), onclick: () => start({ trial: true }) },
    t("Try 3 pages first"));
  const picker = keyPicker(engine, chooseKey);
  nodes.push(estimateLine, picker ? keyLine : null, status, h("div", { class: "actions" }, picker, go, trial));
  update();
  return h("div", {}, ...nodes);
}

// --- review and edit, page by page ------------------------------------------------------------

const VIEW_KEY = "bmid-review-view";
function loadView() {
  try { return JSON.parse(localStorage.getItem(VIEW_KEY)) || {}; } catch (_) { return {}; }
}
function saveView(view) {
  try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch (_) { /* private window */ }
}

// The pages of a converted file, beside the original: opens on the first page to check.
async function reviewPanel(d, engine, pageArg) {
  const id = d.id;
  const paged = d.paged;
  const total = paged ? d.page_count : 0;
  const hasImage = d.kind === ".pdf" || d.as_pages;
  let page = paged ? Math.min(Math.max(1, Number(pageArg) || d.flagged[0] || d.converted[0] || 1), total) : 0;
  let saved = "";
  let current = {};
  const view = { mode: "both", image: true, ...loadView() };

  const image = h("img", { class: "page-image", alt: "" });
  // The server draws each page picture on first request and keeps it. Asking for pages
  // ahead of time means a page shows at once, not as a blank pane while it is drawn.
  const pictureUrl = (n) => fileUrl("/api/doc/image", { id: d.id, page: n });
  const asked = new Set();
  const drawAhead = (n) => new Promise((resolve) => {
    if (asked.has(n) || n < 1 || n > total) { resolve(); return; }
    asked.add(n);
    const img = new Image();
    img.onload = img.onerror = () => resolve();
    img.src = pictureUrl(n);
  });
  const imagePane = h("div", { class: "pane image-pane" }, image);
  const editor = h("textarea", { class: "editor", spellcheck: "false", "aria-label": t("The Markdown, which you can edit") });
  const preview = h("div", { class: "pane preview markdown", "aria-label": t("Preview") });
  const notes = h("div", { class: "page-notes" });
  const state = h("span", { class: "save-state", role: "status" });
  const dirty = () => !editor.disabled && editor.value !== saved;

  const assetUrl = (src) => fileUrl("/api/doc/asset", { id: d.id, path: src });
  let previewTimer = null;
  const renderPreview = () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (view.mode === "edit") return;
      try { preview.replaceChildren(renderMarkdown(editor.value, assetUrl)); }
      catch (err) { preview.replaceChildren(h("p", { class: "error", text: t("The preview failed: {error}", { error: err.message }) })); }
    }, 200);
  };
  const setState = (text, kind) => { state.textContent = text; state.className = "save-state" + (kind ? " " + kind : ""); };

  const save = h("button", { type: "button", class: "primary" }, t("Save"));
  const again = h("button", { type: "button" }, t("Transcribe this page again"));
  const prev = h("button", { type: "button", "aria-label": t("Previous page") }, "‹ " + t("Previous"));
  const next = h("button", { type: "button", "aria-label": t("Next page") }, t("Next") + " ›");
  const pageInput = h("input", { type: "number", class: "page-no", min: 1, max: total, "aria-label": t("Page number") });
  const toCheck = h("select", { class: "to-check", "aria-label": t("Pages to check") });

  const fillToCheck = () => {
    const flagged = Object.keys(d.checks).map(Number).sort((a, b) => a - b);
    toCheck.replaceChildren(h("option", { value: "" }, flagged.length ? t("Pages to check ({n})", { n: flagged.length }) : t("No pages to check")),
      flagged.map((n) => h("option", { value: String(n) }, t("Page {n}", { n }))));
    toCheck.disabled = !flagged.length;
  };

  const fillNotes = () => {
    const items = [];
    if (!current.converted) items.push(h("li", { text: t("This page is not converted yet.") }));
    if (current.scanned) items.push(h("li", { class: "info", text: t("Little or no text layer here, so the free check has nothing to compare: look at it beside the page image.") }));
    for (const note of current.notes || []) items.push(h("li", { class: "flag", text: t(note) }));
    // A bare dollar amount has a one-click fix: the converter's own rule, then a save.
    const money = (current.notes || []).some((note) => / dollar amounts? \(|^A dollar amount,/.test(note));
    const fix = money && !editor.disabled ? h("button", { type: "button", class: "fix", onclick: async () => {
      fix.disabled = true;
      try {
        const out = await api("/api/doc/fix-money", { markdown: editor.value });
        if (out.markdown !== editor.value) {
          editor.value = out.markdown;
          renderPreview();
          await savePage();
        }
      } catch (err) {
        setState(err.message, "error");
        fix.disabled = false;
      }
    } }, t("Write the amounts as money")) : null;
    notes.replaceChildren(items.length ? h("div", {}, h("ul", {}, items), fix)
      : h("p", { class: "ok", text: paged ? t("Nothing to check on this page: its words and numbers match the PDF's text.") : "" }));
    notes.hidden = !items.length && !paged;
  };

  const confirmLeave = () => !dirty() || confirm(t("This page has changes you have not saved. Leave without saving them?"));

  async function load(n, force) {
    if (!force && !confirmLeave()) { pageInput.value = page; return; }
    page = n;
    pageInput.value = n;
    S.history[S.history.length - 1] = ["doc", [id, String(n)]];
    setState(t("Loading..."));
    current = await api(`/api/doc/page?id=${encodeURIComponent(id)}&page=${n}`);
    if (hasImage && paged) {
      image.src = pictureUrl(n);
      image.alt = t("Page {n} of the original", { n });
      drawAhead(n + 1);
      drawAhead(n + 2);
    }
    editor.value = current.markdown;
    saved = current.markdown;
    editor.disabled = !current.converted;
    again.textContent = t(current.converted ? "Transcribe this page again" : "Convert this page");
    again.hidden = !paged || (!engine.ready && current.converted);
    prev.disabled = n <= 1;
    next.disabled = n >= total;
    setState(t(current.converted ? (current.edited ? "Edited by hand" : "") : "Not converted yet"));
    fillNotes();
    renderPreview();
  }

  async function savePage() {
    if (editor.disabled) return;
    save.disabled = true;
    setState(t("Saving..."));
    try {
      const out = await api("/api/doc/page", { id: d.id, page, markdown: editor.value });
      saved = editor.value;
      current.notes = out.notes;
      current.edited = true;
      if (out.notes.length) d.checks[String(page)] = out.notes; else delete d.checks[String(page)];
      fillToCheck();
      fillNotes();
      setState(t(out.notes.length ? "Saved. The check still finds something: see above." : "Saved"), out.notes.length ? "warn" : "ok");
    } catch (err) {
      setState(err.message, "error");
    } finally {
      save.disabled = false;
    }
  }

  again.addEventListener("click", async () => {
    if (dirty()) { setState(t("Save or undo your changes first."), "error"); return; }
    if (current.edited && !confirm(t(engine.local || engine.key_tier === "free"
        ? "This page has your edits. Transcribing it again replaces them. Go ahead?"
        : "This page has your edits. Transcribing it again replaces them, and pays for this page again. Go ahead?"))) return;
    again.disabled = true;
    try {
      const job = await api("/api/doc/convert", { id: d.id, pages: String(page), again: current.converted,
                                                  text_only: !engine.ready, whole_pages: d.whole_pages });
      watchRun(job);
      const forPage = page;
      const llama = waitLlama(t("Transcribing page {n}", { n: forPage }), pdfBonus(d.kind === ".pdf"));
      if (llama) notes.before(llama);
      onRun((j) => {
        if (!again.isConnected) return false;
        if (j.id !== job.id) return undefined;
        setState(runLine(j));
        if (j.status === "running") return undefined;
        if (llama) llama.remove();
        again.disabled = false;
        if (j.status === "failed") setState(t(j.error), "error");
        else if (page === forPage) load(forPage, true);
        return false;
      });
    } catch (err) {
      setState(err.message, "error");
      again.disabled = false;
    }
  });

  editor.addEventListener("input", () => { setState(dirty() ? t("Unsaved changes") : ""); renderPreview(); });
  editor.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") { ev.preventDefault(); savePage(); }
  });
  save.addEventListener("click", savePage);
  prev.addEventListener("click", () => load(page - 1));
  next.addEventListener("click", () => load(page + 1));
  pageInput.addEventListener("change", () => {
    const n = Math.round(Number(pageInput.value));
    if (n >= 1 && n <= total && n !== page) load(n); else pageInput.value = page;
  });
  toCheck.addEventListener("change", () => { if (toCheck.value) load(Number(toCheck.value)); toCheck.value = ""; });

  // The layout: Edit, Preview or Both, with or without the page picture beside them.
  const body = h("div", { class: "review-body" });
  const right = h("div", { class: "pane-group" }, editor, preview);
  const tabs = ["edit", "preview", "both"].map((mode) =>
    h("button", { type: "button", class: "tab", "data-mode": mode, onclick: () => { view.mode = mode; layout(); } },
      t({ edit: "Edit", preview: "Preview", both: "Side by side" }[mode])));
  const showImage = h("input", { type: "checkbox", id: "showimage", checked: view.image, onchange: () => { view.image = showImage.checked; layout(); } });
  const layout = () => {
    saveView(view);
    for (const tab of tabs) tab.setAttribute("aria-pressed", String(tab.dataset.mode === view.mode));
    editor.hidden = view.mode === "preview";
    preview.hidden = view.mode === "edit";
    const withImage = hasImage && paged && view.image;
    imagePane.hidden = !withImage;
    body.className = `review-body mode-${view.mode}${withImage ? " with-image" : ""}`;
    renderPreview();
  };
  body.append(imagePane, right);

  S.unsaved = dirty;
  fillToCheck();
  layout();
  if (hasImage && paged) {
    // Stay on the loading screen until the page on screen and up to nine after it are
    // drawn (half a minute at most, so a slow file cannot keep the review away).
    const first = Array.from({ length: Math.min(10, total - page + 1) }, (_, i) => page + i);
    let ready = 0;
    const counted = () => loadingNote(t("Preparing the page pictures: {done} of {total}", { done: ready, total: first.length }));
    counted();
    await Promise.race([
      Promise.all(first.map((n) => drawAhead(n).then(() => { ready += 1; counted(); }))),
      sleep(30000)]);
  }
  await load(page, true);
  if (hasImage && paged && !image.complete) {
    // Kept by the server now, so this is quick: the picture is in before the screen shows.
    await Promise.race([new Promise((resolve) => { image.onload = image.onerror = resolve; }), sleep(5000)]);
  }

  const nav = paged ? h("div", { class: "page-nav" }, prev,
    h("label", { class: "inline" }, t("Page") + " ", pageInput, " " + t("of {total}", { total })), next, toCheck) : null;
  return h("section", { class: "card review" },
    h("div", { class: "review-head" },
      h("h2", { text: d.flagged.length ? t("Review: {what} to check", { what: plural(d.flagged.length, "page") }) : t("Review") }),
      h("p", { class: "intro", text: t(paged ? "Each page beside the original. Edits are saved into the result." : "The whole file. Edits are saved into the result.") })),
    nav,
    h("div", { class: "review-tools" },
      h("div", { class: "tabs", role: "group", "aria-label": t("View") }, tabs),
      hasImage && paged ? h("label", { class: "check inline" }, showImage, " " + t("Show the page")) : null,
      h("span", { class: "spacer" }), state, again, save),
    notes, body);
}
