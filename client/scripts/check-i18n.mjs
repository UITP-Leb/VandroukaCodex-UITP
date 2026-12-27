import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const LOCALES_DIR = path.join(process.cwd(), "src", "i18n", "locales");
const LANGUAGES = ["ru", "en", "be", "zh"];
const BASE_LANGUAGE = "en";

function flatten(value, prefix = "") {
  return Object.entries(value).flatMap(([key, child]) => {
    const nextKey = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === "object") {
      return flatten(child, nextKey);
    }
    return [[nextKey, child]];
  });
}

function findDuplicateKeys(text) {
  const scopes = [{ keys: new Set(), name: "" }];
  const duplicates = [];
  let i = 0;

  const skipWhitespace = () => {
    while (i < text.length && /\s/.test(text[i])) i += 1;
  };

  const readString = () => {
    let output = "";
    i += 1;
    while (i < text.length) {
      const char = text[i];
      i += 1;
      if (char === "\\") {
        output += text[i] ?? "";
        i += 1;
        continue;
      }
      if (char === "\"") return output;
      output += char;
    }
    return output;
  };

  const readValue = (key) => {
    skipWhitespace();
    if (text[i] === "{") {
      readObject(key);
      return;
    }
    if (text[i] === "\"") {
      readString();
      return;
    }
    if (text[i] === "[") {
      let depth = 0;
      do {
        if (text[i] === "[") depth += 1;
        if (text[i] === "]") depth -= 1;
        i += 1;
      } while (i < text.length && depth > 0);
      return;
    }
    while (i < text.length && !",}]".includes(text[i])) i += 1;
  };

  const readObject = (name) => {
    i += 1;
    scopes.push({ keys: new Set(), name });
    skipWhitespace();
    while (i < text.length && text[i] !== "}") {
      skipWhitespace();
      const key = readString();
      skipWhitespace();
      if (text[i] === ":") i += 1;

      const scope = scopes[scopes.length - 1];
      const prefix = scopes
        .slice(1)
        .map((item) => item.name)
        .filter(Boolean)
        .join(".");
      const fullKey = prefix ? `${prefix}.${key}` : key;

      if (scope.keys.has(key)) duplicates.push(fullKey);
      scope.keys.add(key);
      readValue(key);
      skipWhitespace();
      if (text[i] === ",") i += 1;
      skipWhitespace();
    }
    i += 1;
    scopes.pop();
  };

  skipWhitespace();
  readObject("");
  return duplicates;
}

let failed = false;
const parsed = new Map();

for (const language of LANGUAGES) {
  const file = path.join(LOCALES_DIR, language, "translation.json");
  const text = fs.readFileSync(file, "utf8");
  const duplicates = findDuplicateKeys(text);
  if (duplicates.length > 0) {
    failed = true;
    console.error(`[i18n] ${language}: duplicate keys:\n${duplicates.join("\n")}`);
  }
  const staleFiles = fs
    .readdirSync(path.join(LOCALES_DIR, language))
    .filter((name) => /^generated-\d+\.json$/.test(name));
  if (staleFiles.length > 0) {
    failed = true;
    console.error(`[i18n] ${language}: remove generated overlays: ${staleFiles.join(", ")}`);
  }
  parsed.set(language, JSON.parse(text));
}

const baseKeys = flatten(parsed.get(BASE_LANGUAGE)).map(([key]) => key);
const baseKeySet = new Set(baseKeys);

for (const language of LANGUAGES) {
  const keys = flatten(parsed.get(language)).map(([key]) => key);
  const keySet = new Set(keys);
  const missing = baseKeys.filter((key) => !keySet.has(key));
  const extra = keys.filter((key) => !baseKeySet.has(key));

  if (missing.length > 0 || extra.length > 0) {
    failed = true;
    console.error(`[i18n] ${language}: missing=${missing.length}, extra=${extra.length}`);
    if (missing.length > 0) console.error(`Missing:\n${missing.join("\n")}`);
    if (extra.length > 0) console.error(`Extra:\n${extra.join("\n")}`);
  }

  for (const [key, value] of flatten(parsed.get(language))) {
    // A question mark that stands alone is a dash or a letter that an editor could not save.
    if (typeof value === "string" && (!value.trim() || /\?{2,}|(^|\s)[?？](\s|$)/.test(value))) {
      failed = true;
      console.error(`[i18n] ${language}.${key}: empty or corrupted value`);
    }
  }
}

function placeholders(value) {
  if (typeof value !== "string") return [];
  return [...value.matchAll(/\{\{?\s*([\w.]+)\s*\}?\}/g)]
    .map((match) => match[1])
    .sort();
}

/** Tags in a text are the links and line breaks of <Trans>: a language without them loses the link. */
const tags = (value) => typeof value === "string" ? [...value.matchAll(/<\/?(\w+)\s*\/?>/g)].map((match) => match[0]).sort() : [];

const baseFlat = new Map(flatten(parsed.get(BASE_LANGUAGE)));
for (const language of LANGUAGES) {
  const localized = new Map(flatten(parsed.get(language)));
  for (const [key, baseValue] of baseFlat) {
    const expected = placeholders(baseValue);
    const actual = placeholders(localized.get(key));
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      failed = true;
      console.error(`[i18n] ${language}.${key}: placeholders ${actual.join(",")} != ${expected.join(",")}`);
    }
    const [expectedTags, actualTags] = [baseValue, localized.get(key)].map((value) => tags(value).join(""));
    if (expectedTags !== actualTags) {
      failed = true;
      console.error(`[i18n] ${language}.${key}: tags ${actualTags || "none"} != ${expectedTags || "none"}`);
    }
  }
}

// A key that is asked for but not written, or a value without its parameter, shows a code to the visitor.
const PLURAL_FORMS = ["one", "few", "many", "other"];
const isWritten = (key) => baseKeySet.has(key) || baseKeys.some((item) => item.startsWith(`${key}.`));
const SECTIONS = new Set(Object.keys(parsed.get(BASE_LANGUAGE)));
// Literals that look like keys of a section and are none: names of CMS pictures.
const OTHER_NAMES = new Set(["auth.hero.background", "payment.webpay-logo"]);
// Keys built from parts start with one of these inside a part of the dictionary that the caller has chosen.
const RELATIVE_PREFIXES = ["transportModes."];

function checkUsedKeys(file) {
  // The CMS and its API name their actions the same way ("catalog.update") and have texts of their own.
  const isCms = /src[\\/](payload|app[\\/]api)[\\/]/.test(file);
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const reported = new Set();
  const report = (node, message) => {
    failed = true;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    reported.add(`[i18n] ${path.relative(process.cwd(), file)}:${line + 1}: ${message}`);
  };
  const literals = (node) => ts.isStringLiteralLike(node) ? [node.text]
    : ts.isConditionalExpression(node) ? [...literals(node.whenTrue), ...literals(node.whenFalse)] : [];
  const visit = (node) => {
    ts.forEachChild(node, visit);
    // Keys reach t() through page titles, tables and properties too.
    if (!isCms && ts.isStringLiteralLike(node) && /^\w+(\.[\w-]+)+$/.test(node.text) && !OTHER_NAMES.has(node.text)
      && SECTIONS.has(node.text.split(".")[0]) && !isWritten(node.text) && !isWritten(`${node.text}_other`)) {
      report(node, `no text for "${node.text}"`);
    }
    if (!ts.isCallExpression(node) || !/^(t|tRoot|i18n(ext)?\.t)$/.test(node.expression.getText())) return;
    const start = node.arguments[0] && ts.isTemplateExpression(node.arguments[0]) ? node.arguments[0].head.text : "";
    if (/^\w+\./.test(start) && !RELATIVE_PREFIXES.includes(start) && !baseKeys.some((key) => key.startsWith(start))) {
      report(node, `no text starts with "${start}"`);
    }
    const given = node.arguments.find((argument) => ts.isObjectLiteralExpression(argument))?.properties ?? [];
    const names = given.map((property) => ts.isSpreadAssignment(property) ? "..." : property.name.getText());
    for (const key of node.arguments[0] ? literals(node.arguments[0]) : []) {
      // Keys without a section belong to a part of the dictionary that the caller has chosen.
      if (!/^\w+(\.[\w-]+)+$/.test(key)) continue;
      const hasForms = names.includes("count") && PLURAL_FORMS.every((form) => baseKeySet.has(`${key}_${form}`));
      if (!hasForms && !isWritten(key)) {
        report(node, `no text for "${key}"`);
        continue;
      }
      const missing = placeholders(baseFlat.get(hasForms ? `${key}_other` : key)).filter((name) => !names.includes(name));
      if (missing.length > 0 && !names.includes("...") && !names.includes("returnObjects")) {
        report(node, `"${key}" gets no ${missing.join(", ")}`);
      }
    }
  };
  visit(source);
  for (const problem of reported) console.error(problem);
}

// "Â·" and "Ð²": UTF-8 that an editor has opened in a one-byte encoding and saved again.
const WRONG_ENCODING = /[ÂÃÐÑâ][\u0080-\u00bf\u02c6\u02dc\u2013-\u2122]/;

for (const entry of fs.readdirSync(path.join(process.cwd(), "src"), { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(tsx?|json)$/.test(entry.name)) continue;
  const file = path.join(entry.parentPath, entry.name);
  fs.readFileSync(file, "utf8").split("\n").forEach((line, index) => {
    if (!WRONG_ENCODING.test(line)) return;
    failed = true;
    console.error(`[i18n] ${path.relative(process.cwd(), file)}:${index + 1}: characters in a wrong encoding`);
  });
  if (/\.tsx?$/.test(entry.name)) checkUsedKeys(file);
}

for (const language of ["ru", "be", "zh"]) {
  const base = flatten(parsed.get(BASE_LANGUAGE));
  const localized = new Map(flatten(parsed.get(language)));
  const suspicious = base
    .filter(([key, value]) => typeof value === "string" && /[A-Za-z]/.test(value))
    .filter(([key, value]) => localized.get(key) === value)
    .filter(([, value]) => !/^(Vandrouka|BELTRIP|TIC Belarus|Alesya|@Alesya|AI|PDF|FAQ|BYN|USD|EUR|RUB|CNY|ERIP|Google|Google Maps|Apple Maps|Yandex|OpenStreetMap|OSM|CARTO|ESC|VT|NF|Email)$/.test(value))
    .filter(([, value]) => !/^[\w.+-]+@[\w.-]+$/.test(value))
    .filter(([, value]) => /[A-Za-z]/.test(value.replace(/\{\{[^}]+\}\}/g, "")));
  if (suspicious.length > 0) {
    failed = true;
    console.error(`[i18n] ${language}: ${suspicious.length} values still copy English:`);
    console.error(suspicious.map(([key]) => key).join("\n"));
  }
}

const belarusianRussianLetters = flatten(parsed.get("be"))
  .filter(([, value]) => typeof value === "string" && /[иъщ]/i.test(value));
if (belarusianRussianLetters.length > 0) {
  failed = true;
  console.error("[i18n] be: Russian-only letters found outside the explicit brand/code allowlist:");
  console.error(belarusianRussianLetters.map(([key]) => key).join("\n"));
}

const traditionalChineseCharacters = /[體國門這個與為於學時會來說後發裡遊區點開關書處樂義萬東風龍線網頁標題覽聯繫應該還讓見過將從對實現選擇設語寫報導務費預訂隱條資訊衛據續專業聲愛圖備編輯刪總薦歡碼誤敗]/;
const traditionalChineseValues = flatten(parsed.get("zh"))
  .filter(([, value]) => typeof value === "string" && traditionalChineseCharacters.test(value));
if (traditionalChineseValues.length > 0) {
  failed = true;
  console.error("[i18n] zh: Traditional Chinese characters found:");
  console.error(traditionalChineseValues.map(([key]) => key).join("\n"));
}

// Articles and events are separate files, loaded only by the pages that show them.
const CONTENT_COUNTS = {
  articles: { articles: 7, places: 8 },
  events: { calendar: 179 },
};
for (const language of LANGUAGES) {
  for (const [name, expectedCounts] of Object.entries(CONTENT_COUNTS)) {
    const content = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, language, `${name}.json`), "utf8"));
    for (const [section, expectedCount] of Object.entries(expectedCounts)) {
      // The calendar is written in Russian, so it needs no Russian translation.
      const expected = section === "calendar" && language === "ru" ? 0 : expectedCount;
      const count = Object.keys(content[section] ?? {}).length;
      if (count !== expected) {
        failed = true;
        console.error(`[i18n] ${language}/${name}.${section}: ${count} != ${expected}`);
      }
    }
    for (const [key, value] of flatten(content)) {
      if (typeof value !== "string") continue;
      const problem = !value.trim() ? "empty value"
        : /Verified Belarus place|PLACES_400_VERIFIED\.md/i.test(value) ? "source provenance leaked into UI"
          : language === "be" && section(key) !== "calendar" && /[иъщ]/i.test(value) ? "Russian-only letter found"
            : language === "zh" && section(key) !== "calendar" && traditionalChineseCharacters.test(value) ? "Traditional Chinese character found"
              : null;
      if (problem) {
        failed = true;
        console.error(`[i18n] ${language}/${name}.${key}: ${problem}`);
      }
    }
  }
}

function section(key) {
  return key.split(".")[0];
}

const catalogTerms = JSON.parse(fs.readFileSync(path.join(process.cwd(), "src", "i18n", "catalogTerms.json"), "utf8"));
for (const [field, terms] of Object.entries(catalogTerms)) {
  for (const [term, translated] of Object.entries(terms)) {
    for (const language of ["be", "en", "zh"]) {
      if (translated[language]?.trim()) continue;
      failed = true;
      console.error(`[i18n] catalogTerms.${field}.${term}.${language}: empty value`);
    }
  }
}

if (failed) process.exit(1);

console.log("[i18n] dictionaries are complete and duplicate-free");
