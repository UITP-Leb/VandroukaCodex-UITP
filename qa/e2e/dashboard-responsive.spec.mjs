import { test, expect } from "./support.mjs";

const email = process.env.QA_ORGANIZER_EMAIL;
const password = process.env.QA_ORGANIZER_PASSWORD;
const pages = [
 "/ru/dashboard/trips", "/ru/dashboard/friends", "/ru/dashboard/news",
 "/ru/dashboard/profile", "/ru/dashboard/profile/edit", "/ru/dashboard/profile/notifications",
 "/ru/dashboard/profile/security", "/ru/dashboard/settings", "/ru/dashboard/groups",
 "/ru/dashboard/estimates", "/ru/dashboard/saved"
];
async function login(page) {
 await page.goto("/ru/auth", {waitUntil:"domcontentloaded"});
 await page.getByRole("button",{name:"Принять",exact:true}).click({timeout:2000}).catch(()=>{});
 await page.getByLabel("Электронная почта",{exact:true}).fill(email);
 await page.getByLabel("Пароль",{exact:true}).fill(password);
 await page.getByRole("button",{name:"Войти",exact:true}).click();
 await page.waitForURL(/\/ru\/(dashboard|onboarding|register)/,{timeout:15000});
}
async function overflow(page){
 return page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
}
for(const width of [320,360,390,600,768,820,1024,1025]){
 test("dashboard routes are reachable without page overflow at "+width+"px",async({page})=>{
  test.skip(!email||!password,"Disposable QA account required");
  test.setTimeout(140000);
  await page.setViewportSize({width,height:850});
  await login(page);
  for(const path of pages){
   const response=await page.goto(path,{waitUntil:"domcontentloaded"});
   expect.soft(response?.status()??200,path+" HTTP").toBeLessThan(400);
   await expect(page.locator("body")).not.toBeEmpty();
   expect.soft(await overflow(page),path+" horizontal scroll").toBeLessThanOrEqual(2);
  }
 });
}
for(const width of [320,390,768,820,1024,1025]){
 test("personal navigation remains usable at "+width+"px",async({page})=>{
  test.skip(!email||!password,"Disposable QA account required");
  await page.setViewportSize({width,height:900});
  await login(page);
  await page.goto("/ru/dashboard/trips",{waitUntil:"domcontentloaded"});
  const compact=page.locator('[class*="mobileBottomNav"]');
  const sidebar=page.locator("aside").first();
  if(width<=1024){
   await expect(compact).toBeVisible();
   await expect(sidebar).toBeHidden();
   await expect(compact.locator("button")).toHaveCount(3);
   // Without the sidebar the header is the way to the account.
   await page.getByRole("button",{name:"Просмотреть профиль"}).filter({visible:true}).click();
   await expect(page).toHaveURL(/\/ru\/dashboard\/profile$/,{timeout:20000});
   await page.goto("/ru/dashboard/trips",{waitUntil:"domcontentloaded"});
  }else {
   await expect(compact).toBeHidden();
   await expect(sidebar).toBeVisible();
  }
  const create=page.getByRole("button",{name:/Создать новую поездку/});
  await expect(create).toBeVisible();
  await create.click();
  await expect(page).toHaveURL(/\/ru\/onboarding(?:\?|$)/,{timeout:20000});
 });
}
test("my trips list every trip, name the paid plan and report a failed deletion",async({page})=>{
 test.skip(!email||!password,"Disposable QA account required");
 await page.setViewportSize({width:1280,height:900});
 await login(page);
 const now=new Date().toISOString();
 const trips=Array.from({length:9},(_,index)=>({
  id:`many-${index+1}`,owner_id:"qa",name:`Trip number ${index+1}`,description:"",
  start_date:"2027-05-01",end_date:"2027-05-03",created_at:now,updated_at:now,members:[],pending_invites:[],
 }));
 await page.route(/\/trips$/,(route)=>route.request().method()==="GET"&&route.request().resourceType()==="fetch"?route.fulfill({json:trips}):route.fallback());
 let answer;
 const answered=new Promise(resolve=>{answer=resolve;});
 await page.route(/\/trips\/many-\d(\/.*)?$/,async(route)=>{await answered;await route.fulfill({status:500,json:{error:"down"}});});
 await page.goto("/ru/dashboard/trips",{waitUntil:"domcontentloaded"});
 await expect(page.getByRole("button",{name:/Открыть Trip number/})).toHaveCount(trips.length);
 const plan=page.getByRole("button",{name:"Открыть настройки плана"});
 await expect(plan).toContainText("Платный");
 await expect(plan).not.toContainText("Улучшить план");

 await page.getByRole("button",{name:/Удалить поездку/}).first().click();
 const dialog=page.getByRole("dialog");
 await dialog.getByRole("checkbox").check();
 await dialog.getByRole("button",{name:"Удалить",exact:true}).click();
 // The dialog waits for the answer, otherwise nobody would see that the deletion failed.
 await expect(dialog.getByRole("button",{name:"Удалить",exact:true})).toBeDisabled();
 await expect(dialog.getByRole("button",{name:"Отмена",exact:true})).toBeDisabled();
 await page.keyboard.press("Escape");
 await expect(dialog).toBeVisible();
 answer();
 await expect(dialog.getByRole("alert")).toHaveText("Не удалось удалить поездку");
 await expect(dialog.getByRole("button",{name:"Отмена",exact:true})).toBeEnabled();
 await expect(page.getByRole("button",{name:/Открыть Trip number/,includeHidden:true})).toHaveCount(trips.length);
});
test("a trip list that did not load is told from an empty one and loads again",async({page})=>{
 test.skip(!email||!password,"Disposable QA account required");
 await page.setViewportSize({width:1280,height:900});
 let answer={status:503,json:{error:"down"}};
 await page.route(/\/trips$/,(route)=>route.request().method()==="GET"&&route.request().resourceType()==="fetch"?route.fulfill(answer):route.fallback());
 await login(page);
 await page.goto("/ru/dashboard/trips",{waitUntil:"domcontentloaded"});
 const failure=page.getByRole("alert").filter({hasText:"Не удалось загрузить поездки"});
 await expect(failure).toBeVisible({timeout:20000});
 await expect(page.getByText("Поездок пока нет")).toHaveCount(0);
 answer={json:[{id:"back",owner_id:"qa",name:"Trip is back",description:"",start_date:"2027-05-01",end_date:"2027-05-03",members:[],pending_invites:[]}]};
 await failure.getByRole("button",{name:"Повторить",exact:true}).click();
 await expect(page.getByRole("button",{name:/Открыть Trip is back/})).toBeVisible();
 await expect(failure).toHaveCount(0);
});
test("the search opens with Ctrl+K from a Cyrillic layout too",async({page})=>{
 test.skip(!email||!password,"Disposable QA account required");
 await page.setViewportSize({width:1280,height:900});
 await login(page);
 await page.goto("/ru/dashboard/settings",{waitUntil:"networkidle"});
 const palette=page.getByRole("dialog");
 // The key that types "л" is the K key, "к" stands on the R key.
 for(const [key,code,opens] of [["к","KeyR",false],["л","KeyK",true]]){
  await page.evaluate(([key,code])=>document.body.dispatchEvent(new KeyboardEvent("keydown",{key,code,ctrlKey:true,bubbles:true,cancelable:true})),[key,code]);
  await expect(palette).toHaveCount(opens?1:0);
 }
 await page.keyboard.press("Escape");
 await expect(palette).toHaveCount(0);
 await page.keyboard.press("Control+k");
 await expect(palette).toBeVisible();
});
test("the round plus button of the bottom bar starts the trip wizard",async({page})=>{
 test.skip(!email||!password,"Disposable QA account required");
 await page.setViewportSize({width:390,height:844});
 await login(page);
 const created=[];
 page.on("request",request=>{if(request.method()==="POST"&&/\/trips$/.test(new URL(request.url()).pathname))created.push(request.url());});
 await page.goto("/ru/dashboard/groups",{waitUntil:"domcontentloaded"});
 // The bar gives way to the keyboard while the chat, which takes the focus when it opens, is typed in.
 await expect(async()=>{
  await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
  await page.getByRole("button",{name:"Создать маршрут",exact:true}).click({timeout:2000});
 }).toPass({timeout:30000});
 await expect(page).toHaveURL(/\/ru\/onboarding(?:\?|$)/,{timeout:20000});
 expect(created).toEqual([]);
});
test("notifications are closable with Escape and focus restoration",async({page})=>{
 test.skip(!email||!password,"Disposable QA account required");
 await page.setViewportSize({width:390,height:844});
 await login(page);
 await page.goto("/ru/dashboard/trips",{waitUntil:"domcontentloaded"});
 const trigger=page.getByRole("button",{name:/уведомлени/i}).first();
 await expect(trigger).toBeVisible();
 await trigger.click();
 const modal=page.getByRole("dialog",{name:/уведомлени/i});
 await expect(modal).toBeVisible();
 await page.keyboard.press("Escape");
 await expect(modal).toHaveCount(0);
 await expect(trigger).toBeFocused();
});
test("settings compact tabs remain tappable on phone and tablet",async({page})=>{
 test.skip(!email||!password,"Disposable QA account required");
 await login(page);
 for(const width of [320,390,820,1024]){
  await page.setViewportSize({width,height:844});
  await page.goto("/ru/dashboard/settings",{waitUntil:"domcontentloaded"});
  const tabs=page.getByRole("tablist");
  await expect(tabs).toBeVisible();
  const first=tabs.getByRole("tab").first();
  await expect(first).toBeVisible();
  expect(await first.evaluate(el=>el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
 }
});
