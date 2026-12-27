/** The admin panel over HTTP: uploads, catalog cards, trips, moderation, accounts, exports. Runs as a part of qa:api. */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { apiUrl, assert, baseUrl, bearer, request, runId } from "./lib.mjs";

const { Client } = createRequire(new URL("../server/package.json", import.meta.url))("pg");
const catalogId = "qa-poi-mir-culture";
const contentSlug = runId.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** A PNG of random pixels: it cannot be compressed, so its size is known. */
function noisePng(width, height) {
  const row = width * 3 + 1;
  const pixels = randomBytes(row * height);
  for (let line = 0; line < height; line += 1) pixels[line * row] = 0;
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(pixels, { level: 0 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

export async function runAdminChecks(report, organizer) {
  const email = process.env.QA_ADMIN_EMAIL;
  const password = process.env.QA_ADMIN_PASSWORD;
  let authorization = "";

  /** Next.js answers the admin routes, so these requests go to the site and not to the API. */
  async function admin(method, pathname, body, headers = { Authorization: authorization }) {
    const form = body instanceof FormData;
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: { ...headers, ...(body && !form ? { "Content-Type": "application/json" } : {}) },
      body: body ? (form ? body : JSON.stringify(body)) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* CSV or an HTML answer */ }
    return { status: response.status, body: json, text };
  }
  const upload = (pathname, field, bytes, name, type, headers) => {
    const form = new FormData();
    form.set(field, new File([bytes], name, { type }));
    return admin("POST", pathname, form, headers);
  };
  const mediaUpload = "/api/admin/content/media-upload";
  const photoUpload = `/api/admin/content/catalog/${catalogId}/photo`;

  await report.check("admin signs in", async () => {
    const { status, body } = await admin("POST", "/api/admin-users/login", { email, password }, {});
    assert(status === 200 && body?.token, `admin login ${status}`);
    authorization = `JWT ${body.token}`;
  });
  if (!authorization) return;

  await report.check("admin upload routes keep the sign-in and the address allowlist", async () => {
    const small = noisePng(20, 20);
    for (const [pathname, field] of [[mediaUpload, "file"], [photoUpload, "photo"]]) {
      const anonymous = await upload(pathname, field, small, "a.png", "image/png", {});
      const foreign = await upload(pathname, field, small, "a.png", "image/png", { Authorization: authorization, "X-Real-IP": "203.0.113.9" });
      assert(anonymous.status === 401 && foreign.status === 403, `${pathname} ${anonymous.status}/${foreign.status}`);
    }
  });
  await report.check("a 12 MB image is stored under a name that the site serves", async () => {
    const image = noisePng(2100, 2000);
    assert(image.length > 12_000_000, "the picture is too small for this check");
    const { status, body } = await upload(mediaUpload, "file", image, "г. Минск.png", "image/png");
    assert(status === 200 && /^\/uploads\/cms\/[a-zA-Z0-9]/.test(body?.url), `upload ${status} ${body?.url ?? body?.error}`);
    const file = path.resolve("server/uploads/cms", path.basename(body.url));
    try {
      const served = await fetch(`${baseUrl}${body.url}`);
      assert(served.status === 200 && served.headers.get("content-type") === "image/webp", `served ${served.status}`);
    } finally {
      await fs.rm(file, { force: true });
    }
  });
  await report.check("a file over the limit gets a clear answer", async () => {
    const photo = await upload(photoUpload, "photo", Buffer.alloc(16 * 1024 * 1024), "big.jpg", "image/jpeg");
    const image = await upload(mediaUpload, "file", Buffer.alloc(21 * 1024 * 1024), "big.jpg", "image/jpeg");
    const video = await upload(mediaUpload, "file", Buffer.alloc(82 * 1024 * 1024), "big.mp4", "video/mp4");
    assert(photo.status === 413 && photo.body.error.includes("15 МБ"), `photo ${photo.status} ${photo.body?.error}`);
    assert(image.status === 413 && image.body.error.includes("20 МБ"), `image ${image.status} ${image.body?.error}`);
    assert(video.status === 413 && video.body.error.includes("80 МБ"), `video ${video.status} ${video.body?.error}`);
  });
  await report.check("a replaced catalog photo can be restored", async () => {
    const picture = async () => {
      const response = await fetch(`${apiUrl}/api/locations/catalog/${catalogId}/photo.webp`);
      assert(response.status === 200, `photo ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    };
    const before = await picture();
    const picked = noisePng(64, 64);
    // Twice: the editor repeats the upload when the first answer was lost.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const replaced = await upload(photoUpload, "photo", picked, "new.png", "image/png");
      assert(replaced.status === 200, `photo upload ${replaced.status} ${replaced.body?.error}`);
    }
    assert(!before.equals(await picture()), "the new photo is not shown");
    const restored = await admin("POST", `/api/admin/content/catalog/${catalogId}/photo-rollback`);
    assert(restored.status === 200 && restored.body.auditRecorded, `rollback ${restored.status} ${restored.body?.error}`);
    assert(before.equals(await picture()), "another photo came back");
    // This place has the rights at the stored photo only; the form sends its own empty fields.
    const saved = await admin("PATCH", `/api/admin/content/catalog/${catalogId}`, {
      category: "culture", photoSourceUrl: null, photoAttribution: null, photoLicenseCode: null, photoLicenseUrl: null, photoVerifiedAt: null, photoApproved: false,
    });
    assert(saved.status === 200, `save ${saved.status} ${saved.body?.error}`);
    assert(before.equals(await picture()), "saving the card took its photo off the site");
  });

  await report.check("a place with service tags is saved with its own values", async () => {
    const list = await admin("GET", "/api/admin/resources/catalog?q=event-2024&limit=1");
    const row = list.body?.rows?.[0];
    assert(row?.theme_tags?.includes("calendar-event"), `event place ${list.status}`);
    assert(row.content_status === "published" && !row.photo_approved, "this check needs a published place without an approved photo");
    const own = {
      category: row.category, city: row.city, region: row.region, themeTags: row.theme_tags, protectedAreaTags: row.protected_area_tags,
      photoApproved: false, contentStatus: "published", isActive: true,
    };
    const saved = await admin("PATCH", `/api/admin/content/catalog/${row.id}`, own);
    assert(saved.status === 200, `save ${saved.status} ${saved.body?.error}`);
    assert(saved.body.row.rag_status === "pending", "a place outside the index is reported as indexed");
    const unknown = await admin("PATCH", `/api/admin/content/catalog/${row.id}`, { ...own, themeTags: [...row.theme_tags, "no-such-tag"] });
    assert(unknown.status === 400 && unknown.body.error.includes("no-such-tag"), `unknown tag ${unknown.status} ${unknown.body?.error}`);
    const published = await admin("PATCH", "/api/admin/content/catalog/qa-poi-draft-hidden", { contentStatus: "published", isActive: true });
    assert(published.status === 400 && published.body.error.includes("фотографию"), `publish without a photo ${published.status} ${published.body?.error}`);
  });

  await report.check("a refused save tells the editor which field and why", async () => {
    const refusal = async (method, pathname, data, words) => {
      const { status, body, text } = await admin(method, pathname, data);
      const reason = body?.error ?? JSON.stringify(body?.errors);
      assert(status === 400 && reason?.includes(words), `${pathname} ${status} ${reason ?? text}`);
    };
    const published = { status: "published" };
    await refusal("POST", "/api/pages", { ...published, slug: contentSlug, locale: "ru", title: "QA" }, "SEO-заголовок");
    await refusal("POST", "/api/site-links", { ...published, zone: "primary", label_ru: "QA", href: " " }, "Укажите, куда ведёт ссылка");
    await refusal("POST", "/api/site-texts", { ...published, key: "", value_ru: "QA" }, "Укажите ключ текста");
    await refusal("PATCH", `/api/admin/content/catalog/${catalogId}`, { nameBe: "а".repeat(201) }, "Название BE: не длиннее 200");
  });
  await report.check("the blocks of a page leave the site together with the page", async () => {
    const own = { slug: contentSlug, locale: "ru", status: "published", title: "QA", metaTitle: "QA", metaDescription: "QA" };
    const page = await admin("POST", "/api/pages", own);
    const pageId = page.body?.doc?.id;
    assert(page.status === 201 && pageId, `page ${page.status} ${page.text}`);
    const second = await admin("POST", "/api/pages", own);
    if (second.body?.doc?.id) await admin("DELETE", `/api/pages/${second.body.doc.id}`);
    const block = await admin("POST", "/api/page-blocks", { page_slug: contentSlug, locale: "ru", status: "published", kind: "callout", title: "QA" });
    const blockId = block.body?.doc?.id;
    const shown = async () => (await admin("GET", `/api/cms/pages/${contentSlug}?locale=ru`, undefined, {})).body?.page?.blocks?.length ?? 0;
    try {
      assert(second.status === 400 && second.text.includes("уже есть"), `second page of one address ${second.status} ${second.text}`);
      assert(block.status === 201 && blockId, `block ${block.status} ${block.text}`);
      assert(await shown() === 1, "the published block is not on its page");
      const hidden = await admin("PATCH", `/api/pages/${pageId}`, { status: "draft" });
      assert(hidden.status === 200 && await shown() === 0, `the block outlives its page, ${hidden.status}`);
    } finally {
      if (blockId) await admin("DELETE", `/api/page-blocks/${blockId}`);
      await admin("DELETE", `/api/pages/${pageId}`);
    }
  });
  await report.check("only the texts that an editor saved travel to the site", async () => {
    const [copied, edited] = [`qa.${contentSlug}.copied`, `qa.${contentSlug}.edited`];
    const database = new Client({ connectionString: process.env.QA_DATABASE_URL });
    await database.connect();
    try {
      // The release writes the copies of the bundled texts without an editor.
      await database.query("INSERT INTO cms.site_texts (key, status, value_ru) VALUES ($1, 'published', 'QA')", [copied]);
      const saved = await admin("POST", "/api/site-texts", { status: "published", key: edited, value_ru: "QA" });
      assert(saved.status === 201, `save ${saved.status} ${saved.text}`);
      const { translations } = (await admin("GET", "/api/cms/site-content?locale=ru", undefined, {})).body;
      assert(translations[edited] === "QA" && !(copied in translations), `sent ${Object.keys(translations)}`);
    } finally {
      await database.query("DELETE FROM cms.site_texts WHERE key = ANY($1)", [[copied, edited]]);
      await database.end();
    }
  });

  if (organizer) {
    const headers = bearer(organizer);
    const created = await request("/api/trips", { method: "POST", headers, body: JSON.stringify({ name: `${runId}-admin` }) });
    const tripId = created.body?.id;
    const editTrip = (changes) => admin("PATCH", `/api/admin/operations/trips/${tripId}`, changes);
    await report.check("a trip is edited in the admin panel under the rules of the application", async () => {
      assert(tripId, `create trip ${created.response.status}`);
      const dated = await editTrip({ name: `${runId}-admin`, startDate: "2027-05-10", endDate: "2027-05-12" });
      assert(dated.status === 200 && dated.body.row.start_date === "2027-05-10", `dates ${dated.status} ${dated.body?.error}`);
      const trip = await request(`/api/trips/${tripId}`, { headers });
      assert(JSON.stringify(trip.body).includes('"departureDate":"2027-05-10"'), "the copy of the wizard keeps other dates");
      const reversed = await editTrip({ endDate: "2027-05-01" });
      assert(reversed.status === 400 && reversed.body.error.includes("раньше"), `reversed ${reversed.status} ${reversed.body?.error}`);
      const expensive = await editTrip({ totalBudget: 5_000_000 });
      assert(expensive.status === 400 && expensive.body.error.includes("1 000 000"), `budget cap ${expensive.status} ${expensive.body?.error}`);
      const unchanged = await editTrip({ name: `${runId}-admin`, startDate: "2027-05-10", endDate: "2027-05-12" });
      assert(unchanged.status === 200, `unchanged ${unchanged.status}`);
    });
    await report.check("a moderator hides and restores a message, but not one its author deleted", async () => {
      const texts = async () => (await request(`/api/trips/${tripId}/messages`, { headers })).text;
      const post = async (text) => (await request(`/api/trips/${tripId}/messages`, { method: "POST", headers, body: JSON.stringify({ text, type: "user" }) })).body.id;
      const moderate = (id, isDeleted) => admin("PATCH", `/api/admin/moderation/messages/${id}`, { isDeleted });
      const hidden = await post("admin-hides-this");
      const hide = await moderate(hidden, true);
      assert(hide.status === 200 && hide.body.notified, `hide ${hide.status} notified=${hide.body?.notified}`);
      assert(!(await texts()).includes("admin-hides-this"), "the hidden message is still in the chat");
      assert((await moderate(hidden, false)).status === 200 && (await texts()).includes("admin-hides-this"), "the message did not come back");

      const own = await post("author-deletes-this");
      await request(`/api/trips/${tripId}/messages/${own}`, { method: "DELETE", headers });
      assert((await moderate(own, true)).status === 200, "hiding a deleted message is not an error");
      const refused = await moderate(own, false);
      assert(refused.status === 409 && refused.body.error.includes("участник"), `restore ${refused.status} ${refused.body?.error}`);
      const list = await admin("GET", `/api/admin/resources/grouped/messages?id=${tripId}`);
      const marks = Object.fromEntries(list.body.rows.map((row) => [row.id, row.deleted_by_participant]));
      assert(marks[own] === true && marks[hidden] === false, `marks ${JSON.stringify(marks)}`);
    });
    if (tripId) await request(`/api/trips/${tripId}`, { method: "DELETE", headers });
  }

  await report.check("admin accounts keep the password rule and one superadmin", async () => {
    const colleague = `qa-colleague-${Date.now()}@example.test`;
    const account = (secret) => ({ email: colleague, name: "QA colleague", role: "moderator", password: secret });
    const short = await admin("POST", "/api/admin-users", account("elevenchars"));
    assert(short.status === 400 && short.body.errors[0].message.includes("12"), `short password ${short.status}`);
    const created = await admin("POST", "/api/admin-users", account(`${runId}-Password`));
    const id = created.body?.doc?.id;
    assert(created.status === 201 && id, `create ${created.status}`);
    const changed = await admin("PATCH", `/api/admin-users/${id}`, { password: "abc" });
    assert(changed.status === 400, `short new password ${changed.status}`);

    const everyone = await admin("GET", "/api/admin-users?limit=100");
    const superadmins = everyone.body.docs.filter((user) => user.role === "superadmin");
    assert(superadmins.length === 1, `this check needs one superadmin, found ${superadmins.length}`);
    const demoted = await admin("PATCH", `/api/admin-users/${superadmins[0].id}`, { role: "admin" });
    const removed = await admin("DELETE", `/api/admin-users/${superadmins[0].id}`);
    assert(demoted.status === 409 && removed.status === 409, `last superadmin ${demoted.status}/${removed.status}`);
    assert(demoted.body.errors[0].message.includes("последний"), demoted.text);
    assert((await admin("DELETE", `/api/admin-users/${id}`)).status === 200, "cleanup of the created account");
  });
  await report.check("the audit log opens for the address that was searched", async () => {
    const q = encodeURIComponent(email);
    const groups = await admin("GET", `/api/admin/resources/grouped/audit?q=${q}`);
    const group = groups.body.rows.find((row) => row.id === email);
    const inside = await admin("GET", `/api/admin/resources/grouped/audit?q=${q}&id=${q}`);
    assert(group && inside.body.total === group.count && inside.body.rows.length > 0, `group ${group?.count}, inside ${inside.body.total}`);
  });
  await report.check("a CSV export holds every row", async () => {
    const list = await admin("GET", "/api/admin/resources/catalog?limit=1");
    const csv = await admin("GET", "/api/admin/resources/users?format=csv&limit=1");
    const users = await admin("GET", "/api/admin/resources/users?limit=1");
    assert(csv.status === 200 && (csv.text.match(/@/g) ?? []).length >= users.body.total, `users ${users.body.total}`);
    assert(/"\d{4}-\d{2}-\d{2}T[\d:.]+Z"/.test(csv.text) && !csv.text.includes('"""20'), "dates carry extra quotes");
    const empty = await admin("GET", `/api/admin/resources/catalog?format=csv&q=${runId}`);
    assert(list.body.total > 0 && empty.status === 200 && empty.text.includes('"id"'), "an empty export has a header");
  });
}
