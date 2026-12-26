import { test, expect } from "./support.mjs";

const email = process.env.QA_ORGANIZER_EMAIL;
const password = process.env.QA_ORGANIZER_PASSWORD;
const api = `${process.env.QA_API_URL}/api`;

/** A signed-in page and a new trip with a plan of 3000 BYN. */
async function openTrip(page, request) {
  await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Принять", exact: true }).click({ timeout: 15_000 }).catch(() => {});
  await page.getByLabel("Электронная почта", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.waitForURL(/\/ru\/(dashboard|onboarding|register)/, { timeout: 20_000 });
  const login = await request.post(`${api}/auth/login`, { data: { email, password } });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const created = await request.post(`${api}/trips`, { headers, data: { name: "Budget check", description: "" } });
  expect(created.status()).toBeLessThan(300);
  const trip = `${api}/trips/${(await created.json()).id}`;
  expect((await request.patch(`${trip}/budget`, { headers, data: { total_budget: 3000 } })).ok()).toBe(true);
  return {
    url: `/ru/dashboard/trip/${trip.split("/").pop()}/budget`,
    remove: () => request.delete(trip, { headers }),
  };
}

test("personal limit, overspending and currency survive a reload", async ({ page, request }) => {
  test.skip(!email || !password, "QA account required");
  test.setTimeout(150_000);
  const trip = await openTrip(page, request);
  try {
    const total = page.locator('[data-alesya-target="budget-total"]');
    const dialog = page.getByRole("dialog");
    await page.goto(trip.url, { waitUntil: "domcontentloaded" });
    await expect(total).toContainText("3 000 BYN");

    await total.getByRole("button", { name: "Настроить бюджет" }).click();
    await dialog.getByLabel("Общий лимит").fill("100");
    await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(total).toContainText("/ 100 BYN");
    await page.reload({ waitUntil: "networkidle" });
    await expect(total).toContainText("/ 100 BYN");

    await page.locator('[data-alesya-target="budget-add"]').click();
    await dialog.getByLabel("Название").fill("Taxi");
    await dialog.getByLabel("Сумма").fill("300");
    await dialog.getByRole("button", { name: "Сохранить", exact: true }).dblclick();
    await expect(dialog).toHaveCount(0);
    await page.reload({ waitUntil: "networkidle" });
    await expect(total).toContainText("300 BYN");
    await expect(total).toContainText("Перерасход 200 BYN");
    await expect(page.getByText("Taxi", { exact: true })).toHaveCount(1);

    await page.getByRole("button", { name: "Сменить валюту" }).click();
    await dialog.getByRole("combobox").selectOption("USD");
    await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(total).toContainText("Перерасход $");
    const converted = await total.innerText();
    await page.reload({ waitUntil: "networkidle" });
    expect(await total.innerText()).toBe(converted);
    await expect(total).not.toContainText("$300");
  } finally {
    await trip.remove();
  }
});

test("an expense saved again after a lost answer is counted once", async ({ page, request }) => {
  test.skip(!email || !password, "QA account required");
  test.setTimeout(120_000);
  const trip = await openTrip(page, request);
  try {
    const total = page.locator('[data-alesya-target="budget-total"]');
    const dialog = page.getByRole("dialog");
    await page.goto(trip.url, { waitUntil: "domcontentloaded" });
    await expect(total).toContainText("3 000 BYN");
    let answers = 0;
    await page.route(/\/budget\/expenses$/, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      answers += 1;
      return answers === 1 ? route.abort() : route.fulfill({ response });
    });
    await page.locator('[data-alesya-target="budget-add"]').click();
    await dialog.getByLabel("Название").fill("Taxi");
    await dialog.getByLabel("Сумма").fill("20");
    await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect.poll(() => answers).toBe(1);
    // The page hears about the saved expense from the server before the person tries again.
    const tripId = trip.url.split("/").at(-2);
    await page.evaluate((id) => window.dispatchEvent(new CustomEvent("trip-budget-updated", { detail: { tripId: id } })), tripId);
    await expect(total).toContainText("20 BYN");
    await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(answers).toBe(2);
    await expect(total).toContainText("20 BYN");
    await expect(page.getByText("Taxi", { exact: true })).toHaveCount(1);
  } finally {
    await trip.remove();
  }
});

test("a budget that failed to load says so and can be loaded again", async ({ page, request }) => {
  test.skip(!email || !password, "QA account required");
  test.setTimeout(120_000);
  const trip = await openTrip(page, request);
  const failing = /\/trips\/[^/]+\/(budget|workspace)(\?|$)/;
  try {
    await page.route(failing, (route) => route.fulfill({ status: 500, json: { error: "unavailable" } }));
    await page.goto(trip.url, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Не удалось загрузить бюджет")).toBeVisible({ timeout: 40_000 });
    await expect(page.locator('[data-alesya-target="budget-total"]')).toHaveCount(0);
    await page.unroute(failing);
    await page.getByRole("button", { name: "Повторить", exact: true }).click();
    await expect(page.locator('[data-alesya-target="budget-total"]')).toContainText("3 000 BYN");
  } finally {
    await trip.remove();
  }
});
