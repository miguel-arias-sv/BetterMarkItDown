// The page's languages. Texts are written in English in the code, and the English text
// itself is the key: t("Add key") looks it up in the chosen language's dictionary
// (lang-es.js), and a text with no translation yet shows in English.
//
// Variable parts are named: t("Use {name}", { name }) is translated as a whole, as
// "Usar {name}". Messages that come from the server (errors, suggestions, progress) are
// English sentences with the variable parts already in: t(message) finds them among the
// patterns in MESSAGES (kept apart, so a page text like "{done} of {total}" never matches
// a stray sentence), and failing that translates them sentence by sentence.
//
// The command line and the marks inside the Markdown stay in English: agents read them.
"use strict";

const LANGUAGES = { en: "English", es: "Español" };
const DICTIONARIES = {};               // filled by lang-*.js: DICTIONARIES.es = { ... }
const MESSAGES = {};                   // the server's messages, as patterns: MESSAGES.es
let LANG = "en";

function pickLanguage(saved) {
  if (saved && LANGUAGES[saved]) return saved;
  const asked = (navigator.languages || [navigator.language || "en"])
    .map((l) => String(l).slice(0, 2).toLowerCase()).find((l) => LANGUAGES[l]);
  return asked || "en";
}

function setLanguage(lang) {
  LANG = LANGUAGES[lang] ? lang : "en";
  document.documentElement.lang = LANG;
}

const fill = (text, vars) => (vars
  ? text.replace(/\{(\w+)\}/g, (all, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : all))
  : text);

// Patterns from the dictionary's keys with {slots}, built once per language.
const PATTERNS = {};
function patterns() {
  if (PATTERNS[LANG]) return PATTERNS[LANG];
  const dict = MESSAGES[LANG] || {};
  PATTERNS[LANG] = Object.keys(dict).filter((k) => /\{\w+\}/.test(k)).map((key) => {
    const names = [];
    const source = key.split(/(\{\w+\})/).map((part) => {
      const slot = part.match(/^\{(\w+)\}$/);
      if (slot) { names.push(slot[1]); return "(.+?)"; }
      return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }).join("");
    return { re: new RegExp(`^${source}$`, "s"), names, out: dict[key] };
  });
  return PATTERNS[LANG];
}

function lookup(text) {
  const dict = DICTIONARIES[LANG] || {};
  if (Object.hasOwn(dict, text)) return dict[text];
  const messages = MESSAGES[LANG] || {};
  if (Object.hasOwn(messages, text)) return messages[text];
  for (const p of patterns()) {
    const m = text.match(p.re);
    if (m) {
      // The variable parts may be English words the dictionary also knows ("running on
      // the {where}"), so each is looked up too.
      const vars = Object.fromEntries(p.names.map((n, i) => [n, translatePiece(m[i + 1])]));
      return fill(p.out, vars);
    }
  }
  return null;
}

function translatePiece(piece) {
  const found = lookup(piece);
  return found !== null ? found : piece;
}

// t(text, vars): this text in the page's language.
function t(text, vars) {
  if (text === null || text === undefined || text === "") return text;
  text = String(text);
  if (LANG === "en") return fill(text, vars);
  const found = lookup(text);
  if (found !== null) return fill(found, vars);
  if (!vars) {
    // A server message made of several sentences: translate each one it knows.
    const sentences = text.match(/[^.!?:]+(?:[.!?:]+(?=\s|$)|$)\s*/g);
    if (sentences && sentences.length > 1) {
      return sentences.map((s) => {
        const core = s.trim();
        const done = lookup(core);
        return done !== null ? s.replace(core, done) : s;
      }).join("");
    }
  }
  return fill(text, vars);
}
