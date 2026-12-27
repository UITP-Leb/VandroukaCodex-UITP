import { test, expect } from "./support.mjs";

const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");
const DRAFT_KEY = "vandrouka.onboarding.draft.v1";

const heading = {
  type: "С кем вы путешествуете?",
  friends: "Пригласите друзей",
  budget: "Хотите, чтобы поездка планировалась с учётом бюджета?",
  departure: "Откуда вы начинаете поездку?",
  dates: "Когда вы путешествуете?",
};

/** A signed-in person: their API and their trips, which are removed at the end. */
async function person(request, role) {
  const email = process.env[`QA_${role}_EMAIL`];
  const password = process.env[`QA_${role}_PASSWORD`];
  const login = await request.post(`${apiBase}/api/auth/login`, { data: { email, password } });
  expect(login.status()).toBe(200);
  const { accessToken, user } = await login.json();
  const call = async (method, path, data) => {
    const response = await request.fetch(`${apiBase}/api${path}`, {
      method, data, headers: { Authorization: `Bearer ${accessToken}` },
    });
    return { status: response.status(), body: await response.json().catch(() => null) };
  };
  const ownTrips = async () => (await call("GET", "/trips")).body.filter((trip) => trip.owner_id === user.id);
  const before = new Set();
  for (const trip of await ownTrips()) {
    // A draft left by an interrupted run would be continued instead of a new trip. A trip made
    // outside the wizard has no trip type and belongs to other tests.
    const answers = trip.creationState;
    if (answers?.onboardingCompleted === false && answers.tripType != null) await call("DELETE", `/trips/${trip.id}`);
    else before.add(trip.id);
  }
  return {
    id: user.id, email, password, call,
    newTrips: async () => (await ownTrips()).filter((trip) => !before.has(trip.id)),
    cleanUp: async () => {
      for (const trip of await ownTrips()) if (!before.has(trip.id)) await call("DELETE", `/trips/${trip.id}`);
    },
  };
}

async function openWizard(page, who) {
  page.setDefaultTimeout(30_000);
  await page.goto("/ru/auth?redirect=%2Fru%2Fonboarding", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Принять", exact: true }).click({ timeout: 3_000 }).catch(() => {});
  await page.getByLabel("Электронная почта", { exact: true }).fill(who.email);
  await page.getByLabel("Пароль", { exact: true }).fill(who.password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/ru\/(?:register|onboarding)(?:\?|$)/, { timeout: 30_000 });
  await page.waitForLoadState("load");
  await page.goto("/ru/onboarding", { waitUntil: "domcontentloaded" });
}

const step = (page, name) => expect(page.getByRole("heading", { name: heading[name] })).toBeVisible({ timeout: 30_000 });
const eventually = (read) => expect.poll(read, { timeout: 30_000 });
const press = (page, name) => page.getByRole("button", { name, exact: true }).click();
const isoDay = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function createDraft(who, answers) {
  const { body: trip } = await who.call("POST", "/trips", { name: `QA draft ${Date.now()}`, description: "" });
  const saved = await who.call("PATCH", `/trips/${trip.id}/creation`, { onboardingCompleted: false, tripType: "solo", ...answers });
  expect(saved.status).toBe(200);
  return trip.id;
}

test.beforeEach(({}, testInfo) => {
  test.setTimeout(240_000);
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
});

test("the wizard continues only an own draft and starts anew after the trip is listed", async ({ page, request }) => {
  const friend = await person(request, "ORGANIZER");
  const me = await person(request, "MEMBER");
  try {
    const friendsTrip = await createDraft(friend, { tripType: "friends", step: "budget", budgetAmount: 777 });
    const invited = await friend.call("POST", `/trips/${friendsTrip}/invite`, { emails: [me.email] });
    const token = new URL(invited.body.results[0].url).searchParams.get("token");
    expect((await me.call("POST", `/trips/invites/${encodeURIComponent(token)}/accept`, {})).status).toBe(200);

    await openWizard(page, me);
    await step(page, "type");
    await press(page, "Соло-поездка");
    await step(page, "budget");
    await page.getByRole("spinbutton").first().fill("400");
    await eventually(async () => (await me.newTrips())[0]?.total_budget).toBe(400);
    const mine = (await me.newTrips())[0];
    expect(mine.name).toBe("Минск — Культура и история");
    const untouched = (await friend.call("GET", `/trips/${friendsTrip}/creation`)).body;
    expect([untouched.tripType, untouched.budgetAmount]).toEqual(["friends", 777]);

    // Another device: nothing is stored in the browser, the saved answers come from the server.
    await page.evaluate((key) => localStorage.removeItem(key), DRAFT_KEY);
    await page.reload({ waitUntil: "domcontentloaded" });
    await step(page, "budget");
    await expect(page.getByRole("spinbutton").first()).toHaveValue("400");
    expect(await me.newTrips()).toHaveLength(1);

    // The trip was finished elsewhere: this page must not turn it back into a draft.
    expect((await me.call("PATCH", `/trips/${mine.id}/creation`, { onboardingCompleted: true })).status).toBe(200);
    await page.getByRole("spinbutton").first().fill("500");
    await expect(page).toHaveURL(new RegExp(`/dashboard/trip/${mine.id}`), { timeout: 30_000 });
    expect((await me.call("GET", `/trips/${mine.id}`)).body.total_budget).toBe(400);
    await page.goto("/ru/onboarding", { waitUntil: "domcontentloaded" });
    await step(page, "type");
  } finally {
    await me.cleanUp();
    await friend.cleanUp();
  }
});

test("past dates of a draft are asked again and a failed route can be repeated", async ({ page, request }) => {
  const me = await person(request, "ORGANIZER_B");
  try {
    const { body: catalog } = await me.call("GET", "/locations/catalog?limit=3");
    const places = catalog.items.slice(0, 3).map((place, order) => ({ placeId: place.id, order }));
    const tripId = await createDraft(me, {
      step: "transport",
      travelDates: { departureDate: isoDay(-9), returnDate: isoDay(-7), flexibleDates: false },
      routePlanning: { routeInitialized: true, selectedRouteStops: places },
    });
    await openWizard(page, me);
    await step(page, "dates");
    await expect(page.getByText("Даты поездки уже прошли. Выберите новые.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Продолжить", exact: true })).toBeDisabled();
    await press(page, "Следующий месяц");
    await page.locator("button[data-date]:not([disabled])").nth(3).click();
    await page.locator("button[data-date]:not([disabled])").nth(5).click();
    await press(page, "Продолжить");
    await press(page, "Продолжить");
    await press(page, "Следующий шаг");

    const routeUrl = `**/trips/${tripId}/route`;
    await page.route(routeUrl, (route) =>
      route.request().method() === "GET" ? route.fallback() : route.fulfill({ status: 503, json: { error: "unavailable" } }));
    await press(page, "Перейти в планировщик");
    await expect(page.getByText("Не удалось сохранить поездку. Проверьте интернет и попробуйте снова.")).toBeVisible({ timeout: 30_000 });
    expect((await me.call("GET", `/trips/${tripId}/creation`)).body.onboardingCompleted).toBe(false);

    await page.unroute(routeUrl);
    await press(page, "Перейти в планировщик");
    await expect(page).toHaveURL(new RegExp(`/dashboard/trip/${tripId}`), { timeout: 30_000 });
    expect((await me.call("GET", `/trips/${tripId}/creation`)).body.onboardingCompleted).toBe(true);
    const { body: route } = await me.call("GET", `/trips/${tripId}/route`);
    const saved = route.stops.map((stop) => stop.placeId).filter(Boolean);
    expect(saved).toEqual(places.map((place) => place.placeId));
  } finally {
    await me.cleanUp();
  }
});

test("places above the plan limit are refused in the open and none of the chosen ones is lost", async ({ page, request }) => {
  const me = await person(request, "ORGANIZER_B");
  try {
    const { body: catalog } = await me.call("GET", "/locations/catalog?limit=6");
    const places = catalog.items.slice(0, 6).map((place, order) => ({ placeId: place.id, order }));
    const answers = (count) => ({
      travelDates: { departureDate: isoDay(20), returnDate: isoDay(23), flexibleDates: false },
      routePlanning: {
        routeInitialized: true,
        selectedRouteStops: places.slice(0, count),
        recommendedPlaceIds: ["qa-poi-grodno-culture"], // only a place with a photo is recommended
      },
    });
    const limit = "На бесплатном тарифе можно добавить не более 5 локаций в маршрут.";
    const tripId = await createDraft(me, { step: "routePlanning", ...answers(5) });
    const chosen = async () => (await me.call("GET", `/trips/${tripId}/creation`)).body.routePlanning.selectedRouteStops.length;

    await openWizard(page, me);
    await page.getByRole("button", { name: "Добавить в маршрут", exact: true }).click();
    await expect(page.getByText(limit)).toBeVisible();
    await press(page, "Продолжить");
    await eventually(async () => (await me.call("GET", `/trips/${tripId}/creation`)).body.step).toBe("transport");
    expect(await chosen()).toBe(5);

    // A route chosen while more was allowed stays in the wizard until it fits the plan.
    await me.call("PATCH", `/trips/${tripId}/creation`, { step: "transport", ...answers(6) });
    await page.evaluate((key) => localStorage.removeItem(key), DRAFT_KEY);
    await page.reload({ waitUntil: "domcontentloaded" });
    await press(page, "Следующий шаг");
    await press(page, "Перейти в планировщик");
    await expect(page.getByText(limit)).toBeVisible({ timeout: 30_000 });
    expect((await me.call("GET", `/trips/${tripId}/creation`)).body.onboardingCompleted).toBe(false);
    expect(await chosen()).toBe(6);
  } finally {
    await me.cleanUp();
  }
});

test("a trip left on the summary is a trip: a new wizard starts anew and opening it saves the route", async ({ page, request }) => {
  const me = await person(request, "ORGANIZER_B");
  try {
    const { body: catalog } = await me.call("GET", "/locations/catalog?limit=6");
    const places = catalog.items.slice(0, 6).map((place, order) => ({ placeId: place.id, order }));
    const tripId = await createDraft(me, {
      step: "transport",
      travelDates: { departureDate: isoDay(20), returnDate: isoDay(23), flexibleDates: false },
      routePlanning: { routeInitialized: true, selectedRouteStops: places },
    });
    await openWizard(page, me);
    await press(page, "Следующий шаг");
    const summary = page.getByRole("button", { name: "Перейти в планировщик", exact: true });
    await expect(summary).toBeVisible();
    await expect(page.getByText("4 дня, 3 ночи", { exact: true })).toBeVisible();
    const year = isoDay(20).slice(0, 4);
    await expect(page.getByText(new RegExp(`^\\d{1,2} [а-я]+ ${year} — \\d{1,2} [а-я]+ \\d{4}$`))).toBeVisible();
    await eventually(async () => (await me.call("GET", `/trips/${tripId}/creation`)).body.step).toBe("placeholder");
    await page.waitForTimeout(1_000);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(summary).toBeVisible({ timeout: 30_000 });

    // Left by its address, not through the page: "new trip" in the same tab means another trip.
    await page.goto("/ru/dashboard/trips", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3_500);
    await page.getByRole("button", { name: /Создать новую поездку/ }).click();
    await step(page, "type");

    // The first opening from the list ends the wizard; the plan allows five places of the six.
    await page.goto(`/ru/dashboard/trip/${tripId}/route`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("На бесплатном тарифе можно добавить не более 5 локаций в маршрут.")).toBeVisible({ timeout: 30_000 });
    await eventually(async () => (await me.call("GET", `/trips/${tripId}/creation`)).body.onboardingCompleted).toBe(true);
    const { body: route } = await me.call("GET", `/trips/${tripId}/route`);
    expect(route.stops.map((stop) => stop.placeId).filter(Boolean)).toEqual(places.slice(0, 5).map((place) => place.placeId));
  } finally {
    await me.cleanUp();
  }
});

test("what a friend has added stays when the wizard ends", async ({ page, request }) => {
  const me = await person(request, "ORGANIZER_B");
  const friend = await person(request, "MEMBER");
  try {
    const { body: catalog } = await me.call("GET", "/locations/catalog?limit=6");
    const ids = catalog.items.slice(0, 6).map((place) => place.id);
    const dates = (first, last) => ({ departureDate: isoDay(first), returnDate: isoDay(last), flexibleDates: false });
    const draftWithFriend = async (step, count) => {
      const tripId = await createDraft(me, {
        tripType: "friends", step, travelDates: dates(20, 23),
        routePlanning: { routeInitialized: true, selectedRouteStops: ids.slice(0, count).map((placeId, order) => ({ placeId, order })) },
      });
      expect((await me.call("PATCH", `/trips/${tripId}`, { startDate: isoDay(20), endDate: isoDay(23) })).status).toBe(200);
      const invited = await me.call("POST", `/trips/${tripId}/invite`, { emails: [friend.email] });
      const token = new URL(invited.body.results[0].url).searchParams.get("token");
      expect((await friend.call("POST", `/trips/invites/${encodeURIComponent(token)}/accept`, {})).status).toBe(200);
      expect((await friend.call("POST", `/trips/${tripId}/locations/selections`, { catalog_location_id: ids[5] })).status).toBe(201);
      return tripId;
    };
    const content = async (tripId) => ({
      stops: (await me.call("GET", `/trips/${tripId}/route`)).body.stops,
      friendsPlaces: (await me.call("GET", `/trips/${tripId}/locations`)).body.selected
        .filter((place) => place.addedBy === friend.id).map((place) => place.id),
    });

    // The dates become shorter than the route the friend has begun.
    const first = await draftWithFriend("transport", 2);
    const { body: begun } = await friend.call("GET", `/trips/${first}/route`);
    const own = { type: "custom", day: 4, time: "15:00", name: "Бабушкин дом", description: "", coordinates: [53.5, 27.5], source: "user-choice" };
    expect((await friend.call("PUT", `/trips/${first}/route`, { ...begun, stops: [...begun.stops, own] })).status).toBe(200);
    const { body: event } = await friend.call("PUT", `/trips/${first}/calendar/events`, { type: "activity", title: "Концерт", date: isoDay(23), time: "19:00" });
    await me.call("PATCH", `/trips/${first}/creation`, { travelDates: dates(20, 21) });
    await openWizard(page, me);
    await press(page, "Следующий шаг");
    await press(page, "Перейти в планировщик");
    await expect(page.getByText("В календаре есть события за пределами новых дат. Сначала перенесите эти события.")).toBeVisible({ timeout: 30_000 });
    expect((await friend.call("DELETE", `/trips/${first}/calendar/events/${event.id}`)).status).toBeLessThan(300);
    await press(page, "Перейти в планировщик");
    await expect(page).toHaveURL(new RegExp(`/dashboard/trip/${first}`), { timeout: 60_000 });
    const finished = await content(first);
    expect(finished.stops.map((stop) => stop.placeId ?? stop.name).sort()).toEqual([own.name, ids[0], ids[1], ids[5]].sort());
    expect(finished.stops.find((stop) => stop.name === own.name)).toMatchObject({ day: 2, time: own.time });
    expect(finished.friendsPlaces).toEqual([ids[5]]);

    // A trip left on the summary: the free plan has room for four places beside the one of the friend.
    const second = await draftWithFriend("placeholder", 5);
    await page.goto(`/ru/dashboard/trip/${second}/route`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("На бесплатном тарифе можно добавить не более 5 локаций в маршрут.")).toBeVisible({ timeout: 30_000 });
    await eventually(async () => (await me.call("GET", `/trips/${second}/creation`)).body.onboardingCompleted).toBe(true);
    const opened = await content(second);
    expect(opened.stops.map((stop) => stop.placeId).sort()).toEqual([...ids.slice(0, 4), ids[5]].sort());
    expect(opened.friendsPlaces).toEqual([ids[5]]);
  } finally {
    await me.cleanUp();
  }
});

test("the budget survives a change of currency and a skipped step sets no limit", async ({ page, request }) => {
  const me = await person(request, "ORGANIZER_B");
  try {
    await openWizard(page, me);
    await step(page, "type");
    await press(page, "Соло-поездка");
    await step(page, "budget");
    const amount = page.getByRole("spinbutton").first();
    await amount.fill("400");
    await press(page, "EUR");
    await eventually(async () => Number(await amount.inputValue())).toBeGreaterThan(50);
    await press(page, "USD");
    await press(page, "BYN");
    await expect(amount).toHaveValue("400");
    await eventually(async () => (await me.newTrips())[0]?.total_budget).toBe(400);
    await press(page, "Пропустить шаг");
    await step(page, "departure");
    await eventually(async () => (await me.newTrips())[0]?.total_budget).toBe(0);
  } finally {
    await me.cleanUp();
  }
});

test("invitations follow the friends chosen in the wizard", async ({ page, request }) => {
  const me = await person(request, "ORGANIZER_B");
  const friend = await person(request, "OUTSIDER");
  const inviteLetters = async () => {
    const { mail } = await (await request.get("http://127.0.0.1:4200/events")).json();
    return mail.filter((letter) => letter.recipient === friend.email).length;
  };
  const invites = async () => {
    const [trip] = await me.newTrips();
    return trip ? (await me.call("GET", `/trips/${trip.id}/invites`)).body.items : [];
  };
  const active = async () => (await invites()).filter((invite) => invite.status === "pending");
  const asked = await me.call("POST", "/friends/requests", { email: friend.email });
  try {
    if (asked.status !== 409) {
      const [incoming] = (await friend.call("GET", "/friends/requests")).body;
      expect((await friend.call("POST", `/friends/requests/${incoming.token}/accept`, {})).status).toBeLessThan(300);
    }
    await openWizard(page, me);
    await step(page, "type");
    await press(page, "Поездка с друзьями");
    await step(page, "friends");
    const before = await inviteLetters();
    await press(page, "Пригласить");
    await eventually(async () => (await active()).length).toBe(1);
    await eventually(inviteLetters).toBeGreaterThan(before);
    const sent = await inviteLetters();

    // A reload restores the choice and does not write to the friend again.
    await page.waitForTimeout(1_000);
    await page.reload({ waitUntil: "domcontentloaded" });
    await step(page, "friends");
    await press(page, "Продолжить");
    await step(page, "budget");
    await page.getByRole("spinbutton").first().fill("900");
    await eventually(async () => (await me.newTrips())[0]?.total_budget).toBe(900);
    expect(await inviteLetters()).toBe(sent);

    // Taking the friend back cancels the invitation and frees the place.
    await press(page, "Назад");
    await step(page, "friends");
    await press(page, "Очистить все");
    await eventually(async () => (await active()).length).toBe(0);
    await expect(page.getByRole("button", { name: "Пригласить", exact: true }).first()).toBeEnabled();

    // One unused link is given out again instead of taking a new place each time.
    await press(page, "Пригласить по ссылке");
    await expect(page.getByText(/Ссылка-приглашение скопирована|Ссылка создана, но не скопировалась/)).toBeVisible();
    await press(page, "Пригласить по ссылке");
    await expect(page.getByText(/Скопирована та же ссылка|Ссылка создана, но не скопировалась/)).toBeVisible();
    expect(await active()).toHaveLength(1);

    // A solo trip has no open invitations.
    await press(page, "Назад");
    await press(page, "Соло-поездка");
    await eventually(async () => (await active()).length).toBe(0);
  } finally {
    await me.cleanUp();
    if (asked.status !== 409) await me.call("DELETE", `/friends/${friend.id}`);
  }
});

test("a slow e-mail invitation does not undo later answers", async ({ page, request }) => {
  const me = await person(request, "ORGANIZER_B");
  try {
    await openWizard(page, me);
    await press(page, "Поездка с друзьями");
    await step(page, "friends");
    await page.route("**/trips/*/invite", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      await route.fallback();
    });
    await press(page, "Пригласить по email");
    await page.locator('input[type="email"]').fill("qa-slow-invite@example.test");
    await press(page, "Отправить приглашение");
    await page.keyboard.press("Escape");
    await press(page, "Продолжить");
    await step(page, "budget");
    await page.getByRole("spinbutton").first().fill("650");
    await eventually(async () => (await me.newTrips())[0]?.creationState?.emailInvites?.length).toBe(1);
    await step(page, "budget");
    await expect(page.getByRole("spinbutton").first()).toHaveValue("650");
  } finally {
    await me.cleanUp();
  }
});

test("the route follows the answers until the person changes it", async ({ page, request }) => {
  const me = await person(request, "ORGANIZER_B");
  try {
    const tripId = await createDraft(me, {
      step: "routePlanning",
      selectedTripGoal: "culture",
      selectedTripGoals: ["culture"],
      travelDates: { departureDate: isoDay(20), returnDate: isoDay(23), flexibleDates: false },
    });
    const planning = async () => (await me.call("GET", `/trips/${tripId}/creation`)).body.routePlanning;
    const stops = async () => (await planning()).selectedRouteStops.map((stop) => stop.placeId);
    const answer = async (answers) => {
      await page.waitForTimeout(1_500); // the page saves the draft with a delay
      expect((await me.call("PATCH", `/trips/${tripId}/creation`, answers)).status).toBe(200);
      await page.evaluate((key) => localStorage.removeItem(key), DRAFT_KEY);
      await page.reload({ waitUntil: "domcontentloaded" });
    };

    await openWizard(page, me);
    await eventually(async () => (await stops()).length).toBe(5);
    const ofCulture = await stops();
    await expect(page.getByText("Минск, Беларусь", { exact: true })).toBeVisible();

    // While the catalog does not answer, the earlier route stays on the screen.
    const isSuggestion = (url) => url.pathname.endsWith("/locations/catalog") && !url.searchParams.has("ids");
    await page.route(isSuggestion, (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }));
    await answer({ selectedTripGoal: "nature", selectedTripGoals: ["nature"], customTripGoal: "Хочу увидеть зоопарк" });
    await expect(page.getByRole("button", { name: /^Редактировать остановку: / })).toHaveCount(5);
    await page.unroute(isSuggestion);

    // Nor does the earlier route become the trip of somebody who leaves before the new one is ready.
    await page.route(isSuggestion, () => {});
    await answer({ step: "routePlanning" });
    await expect(page.getByRole("status").filter({ hasText: /маршрут|места|бюджет|карте/ })).toBeVisible();
    await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    await eventually(stops).toEqual([]);
    await page.unroute(isSuggestion);
    await page.getByRole("button", { name: "Назад" }).first().click();
    await eventually(async () => (await stops()).filter((id) => ofCulture.includes(id)).length).toBe(0);
    await eventually(async () => (await stops()).length).toBe(5);
    const { body: wished } = await me.call("GET", `/locations/catalog?limit=24&wish=${encodeURIComponent("Хочу увидеть зоопарк")}`);
    const ofNature = await stops();
    expect(ofNature.filter((id) => wished.items.some((place) => place.id === id)).length).toBeGreaterThan(0);

    // Removing a place in its window also closes the window: both changes must stay.
    const dialog = page.getByRole("dialog");
    await page.getByRole("button", { name: /^Редактировать остановку: / }).last().click();
    await expect(dialog.getByText("Расстояние", { exact: true })).toBeVisible();
    for (let i = 0; i < 6; i += 1) await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await dialog.getByRole("button", { name: "Убрать из маршрута", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await eventually(stops).toEqual(ofNature.slice(0, -1));

    // The person's own route stays; a start that is not on the map gives no distances.
    await answer({
      selectedTripGoal: "culture", selectedTripGoals: ["culture"], customTripGoal: "",
      departureLocation: { label: "Гомелль", city: "Гомелль", country: "", source: "manual" },
    });
    await eventually(async () => (await planning()).routeBasis).toContain("Гомелль");
    expect(await stops()).toEqual(ofNature.slice(0, -1));
    await page.getByRole("button", { name: /^Редактировать остановку: / }).last().click();
    await expect(dialog.getByRole("heading")).toBeVisible();
    await expect(dialog.getByText("Расстояние", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Adding a place in its window keeps it too. Only a place with a photo is recommended.
    await answer({ routePlanning: { recommendedPlaceIds: ["qa-poi-grodno-culture"] } });
    await page.getByRole("button", { name: /^Подробнее: / }).click();
    await dialog.getByRole("button", { name: "Добавить в маршрут", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await eventually(stops).toEqual([...ofNature.slice(0, -1), "qa-poi-grodno-culture"]);
  } finally {
    await me.cleanUp();
  }
});

test("the start of the trip is the newest choice, and a place that is not found is named", async ({ page, request }) => {
  const me = await person(request, "ORGANIZER_B");
  try {
    const tripId = await createDraft(me, { step: "departure" });
    const departure = async () => (await me.call("GET", `/trips/${tripId}/creation`)).body.departureLocation;
    await page.route("**/geocode?**", async (route) => {
      const place = new URL(route.request().url()).searchParams.get("q");
      if (place === "Брест") await new Promise((resolve) => setTimeout(resolve, 2_000));
      const hit = { Брест: { lat: 52.0976, lon: 23.7341 }, Гродно: { lat: 53.6694, lon: 23.8131 } }[place];
      await route.fulfill(hit ? { json: { ok: true, hit } } : { status: 404, json: { ok: false } });
    });
    await openWizard(page, me);
    await step(page, "departure");
    const field = page.getByRole("textbox");
    const notFound = page.getByText("Не удалось найти это место на карте.", { exact: false });
    await expect(field).toHaveValue("Минск, Беларусь");
    await expect(notFound).toHaveCount(0);

    await field.fill("Гомелль");
    await field.press("Enter");
    await expect(notFound).toBeVisible();
    await eventually(async () => (await departure()).label).toBe("Гомелль");
    expect(await departure()).not.toHaveProperty("lat");

    await field.fill("Брест");
    await field.press("Enter");
    await field.fill("Гродно");
    await field.press("Enter");
    await expect(notFound).toHaveCount(0);
    await page.waitForTimeout(2_500);
    await expect(field).toHaveValue("Гродно");
    await eventually(async () => (await departure()).lat).toBe(53.6694);
  } finally {
    await me.cleanUp();
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test("the calendar scrolls the page and a place is described in the chosen language", async ({ page, request }) => {
    const me = await person(request, "ORGANIZER_B");
    try {
      const { body: catalog } = await me.call("GET", `/locations/catalog?limit=24&wish=${encodeURIComponent("Адам Мицкевич")}`);
      const place = catalog.items.find((item) => item.descriptions?.en && item.descriptions.en !== item.description);
      const tripId = await createDraft(me, {
        step: "dates",
        travelDates: { departureDate: null, returnDate: null, flexibleDates: false },
        budgetMode: "use-budget",
        budgetAmount: 400,
        routePlanning: { routeInitialized: true, selectedRouteStops: [{ placeId: place.id, order: 0 }] },
      });
      const open = async (locale, answers) => {
        await page.waitForTimeout(1_500); // the page saves the draft with a delay
        expect((await me.call("PATCH", `/trips/${tripId}/creation`, answers)).status).toBe(200);
        await page.evaluate((key) => localStorage.removeItem(key), DRAFT_KEY);
        await page.goto(`/${locale}/onboarding`, { waitUntil: "domcontentloaded" });
      };
      await openWizard(page, me);
      await step(page, "dates");
      const week = (day) => page.getByText(day, { exact: true }).locator("..");
      await expect(week("Пн")).toHaveText(/^Пн.*Вс$/);
      const day = page.locator("button[data-date]").nth(16);
      const before = await day.boundingBox();
      const devtools = await page.context().newCDPSession(page);
      const x = before.x + before.width / 2;
      const y = before.y + before.height / 2;
      const touch = (type, touchPoints) => devtools.send("Input.dispatchTouchEvent", { type, touchPoints });
      await touch("touchStart", [{ x, y }]);
      for (let up = 20; up <= 160; up += 20) await touch("touchMove", [{ x, y: y - up }]);
      await touch("touchEnd", []);
      await eventually(async () => before.y - (await day.boundingBox()).y).toBeGreaterThan(50);

      await open("en", { step: "dates" });
      await expect(week("Su")).toHaveText(/^Su.*Sa$/, { timeout: 30_000 });

      await open("en", { step: "budget" });
      const currency = page.getByRole("spinbutton").first().locator("xpath=following-sibling::span");
      await expect(currency).toHaveText("BYN", { timeout: 30_000 });
      expect((await currency.boundingBox()).height).toBeLessThan(30);

      const travelDates = { departureDate: isoDay(20), returnDate: isoDay(23), flexibleDates: false };
      await open("en", { step: "routePlanning", travelDates });
      const stop = page.getByRole("button", { name: /^Edit stop: / });
      await expect(stop.getByRole("button", { name: "Remove from route", exact: true })).toBeVisible({ timeout: 30_000 });
      await stop.click();
      await expect(page.getByRole("dialog").getByText(place.descriptions.en, { exact: true })).toBeVisible();
    } finally {
      await me.cleanUp();
    }
  });
});
