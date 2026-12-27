import { test, expect, openLoaded, tooWide } from "./support.mjs";
const email=process.env.QA_ADMIN_EMAIL;
const password=process.env.QA_ADMIN_PASSWORD;
const widths=[320,360,390,600,768,820,1024,1025];

async function login(page){
 await page.goto("/admin-login",{waitUntil:"domcontentloaded"});
 await page.getByRole("main").getByLabel("Email").fill(email);
 await page.getByRole("main").getByLabel("Пароль").fill(password);
 await page.getByRole("button",{name:"Войти",exact:true}).click();
 await page.waitForURL(/\/admin(?:\/|$)/,{timeout:20000});
}
async function checkOverflow(page,path,width){
 expect.soft(await tooWide(page),path+" "+width+"px horizontal overflow").toEqual([]);
}
for(const width of widths){
 test("admin login layout "+width+"px",async({page})=>{
  await page.setViewportSize({width,height:844});
  await page.goto("/admin-login",{waitUntil:"domcontentloaded"});
  await expect(page.getByRole("form",{name:"Вход администратора"})).toBeVisible();
  const form=page.getByRole("form",{name:"Вход администратора"});
  const input=form.getByLabel("Email");
  expect(await input.evaluate(e=>parseFloat(getComputedStyle(e).fontSize)), "iOS autofocusing font").toBeGreaterThanOrEqual(width<=1024?16:13);
  for(const part of [form,input,form.getByRole("button")]){
   expect(await part.evaluate(e=>getComputedStyle(e).fontFamily)).toContain("Segoe UI");
  }
  await checkOverflow(page,"/admin-login",width);
 });
 test("admin main screens and resources "+width+"px",async({page})=>{
  test.skip(!email||!password,"Disposable Payload admin login required");
  test.setTimeout(160000);
  await page.setViewportSize({width,height:844});
  await login(page);
  const routes=[
   "/admin","/admin/account","/admin/data?resource=catalog",
   "/admin/data?resource=users","/admin/data?resource=messages",
   "/admin/data?resource=trips",
   "/admin/collections/blog-posts","/admin/collections/events",
   "/admin/collections/site-media"
  ];
  for(const path of routes){
   const response=await openLoaded(page,path);
   expect.soft(response?.status()??200,path+" HTTP").toBeLessThan(400);
   await checkOverflow(page,path,width);
  }
  // The path of a record is long and stands beside the account button.
  const {user}=await (await page.request.get("/api/admin-users/me",{headers:{Origin:new URL(page.url()).origin}})).json();
  await openLoaded(page,`/admin/collections/admin-users/${user.id}`);
  await expect(page.locator(".step-nav__last")).toBeVisible();
  const account=await page.locator(".app-header__account").boundingBox();
  expect(account.x+account.width,"the account button beside the path of a record").toBeLessThanOrEqual(width);
 });
}
for(const width of [320,390,820,1024]){
 test("admin details drawer keeps focus, scroll and Escape "+width+"px",async({page})=>{
  test.skip(!email||!password,"Disposable Payload admin login required");
  await page.setViewportSize({width,height:844});
  await login(page);
  await page.goto("/admin/data?resource=trips",{waitUntil:"domcontentloaded"});
  const json=page.getByRole("button",{name:"JSON",exact:true}).first();
  await expect(page.locator(".vandrouka-pagination")).toBeVisible();
  await expect(json).toBeVisible();
  await json.click();
  const dialog=page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal","true");
  await expect(dialog.getByRole("button",{name:"Закрыть"})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(json).toBeFocused();
 });
}
test("the sections of the data manager have the menu, the header and the way back after sign-in",async({page})=>{
 test.skip(!email||!password,"Disposable Payload admin login required");
 test.setTimeout(120000);
 await page.goto("/admin/data?resource=trips",{waitUntil:"domcontentloaded"});
 await expect(page).toHaveURL(/\/admin\/login\?redirect=/);
 await page.getByRole("main").getByLabel("Email").fill(email);
 await page.getByRole("main").getByLabel("Пароль").fill(password);
 await page.getByRole("button",{name:"Войти",exact:true}).click();
 await expect(page).toHaveURL(/\/admin\/data\?resource=trips$/,{timeout:20000});
 const catalog=page.locator(".nav").getByRole("link",{name:"Каталог мест"});
 for(const width of [1024,1280,1440]){
  await page.setViewportSize({width,height:844});
  await page.reload({waitUntil:"domcontentloaded"});
  await expect(page.locator(".app-header__account"),width+"px").toBeVisible();
  // At these widths the menu stands beside the page, so it is open without a click.
  await expect(page.locator(".template-default--nav-open"),width+"px").toBeVisible();
  await catalog.click({trial:true});
 }
 await catalog.click();
 await expect(page).toHaveURL(/resource=catalog/);
 await page.setViewportSize({width:390,height:844});
 await page.reload({waitUntil:"domcontentloaded"});
 await expect(page.locator(".template-default--nav-open")).toHaveCount(0);
 await page.locator(".app-header__mobile-nav-toggler").click();
 await catalog.click({trial:true});
 // The menu covers the whole screen here, so it closes after the choice.
 await page.locator(".nav").getByRole("link",{name:"Поездки",exact:true}).click();
 await expect(page).toHaveURL(/resource=trips/);
 await expect(page.locator(".template-default--nav-open")).toHaveCount(0);
});
test("the names of the places stay readable beside the menu",async({page})=>{
 test.skip(!email||!password,"Disposable Payload admin login required");
 await login(page);
 await page.goto("/admin/data?resource=catalog",{waitUntil:"domcontentloaded"});
 const names=page.locator(".vandrouka-catalog-card h2");
 for(const width of [1024,1280,1536]){
  await page.setViewportSize({width,height:844});
  await expect(names.first()).toBeVisible();
  const narrowest=()=>names.evaluateAll((all)=>Math.min(...all.map((name)=>name.getBoundingClientRect().width)));
  await expect.poll(narrowest,width+"px").toBeGreaterThanOrEqual(100);
 }
});
test("the save buttons of a long form stay below the header",async({page})=>{
 test.skip(!email||!password,"Disposable Payload admin login required");
 await login(page);
 for(const width of [390,1024,1440]){
  await page.setViewportSize({width,height:844});
  await page.goto("/admin/collections/events/create",{waitUntil:"domcontentloaded"});
  const save=page.locator("#action-save");
  await expect(save).toBeVisible({timeout:30000});
  // The fields come after the buttons, and only with them the page is long enough.
  await expect.poll(()=>page.evaluate(()=>{ scrollTo(0,600); return scrollY; })).toBeGreaterThan(500);
  await save.click({trial:true});
  const [header,bar]=await Promise.all([".app-header",".doc-controls"].map((part)=>page.locator(part).boundingBox()));
  expect(bar.y,width+"px").toBeGreaterThanOrEqual(header.y+header.height-1);
 }
});
test("the filter menu of an empty list opens in full",async({page})=>{
 test.skip(!email||!password,"Disposable Payload admin login required");
 await login(page);
 await page.setViewportSize({width:1440,height:900});
 await page.goto("/admin/collections/pages?search=no-such-page",{waitUntil:"domcontentloaded"});
 await page.locator("#toggle-list-filters").click();
 await page.locator(".where-builder__add-first-filter").click();
 await page.locator(".condition__field .rs__control").click();
 const option=page.locator(".rs__menu .rs__option").last();
 await option.scrollIntoViewIfNeeded();
 await option.click({trial:true});
 // Nothing covers or cuts the two ends of the menu.
 expect(await page.locator(".rs__menu").evaluate((menu)=>{
  const box=menu.getBoundingClientRect();
  return [box.top+4,box.bottom-4].every((y)=>menu.contains(document.elementFromPoint(box.left+box.width/2,y)));
 })).toBe(true);
});
test("admin catalog editor supports full-width modal on phone",async({page})=>{
 test.skip(!email||!password,"Disposable Payload admin login required");
 await page.setViewportSize({width:360,height:740});
 await login(page);
 await page.goto("/admin/data?resource=catalog",{waitUntil:"domcontentloaded"});
 const newCard=page.getByRole("button",{name:"Добавить место"});
 await expect(page.locator(".vandrouka-pagination")).toBeVisible();
 await expect(newCard).toBeVisible();
 await newCard.click();
 const editor=page.getByRole("dialog",{name:"Создание записи"});
 await expect(editor).toBeVisible();
 const bounds=await editor.boundingBox();
 expect(bounds).not.toBeNull();
 expect(bounds.width).toBeLessThanOrEqual(360);
 for(const name of ["Отмена","Сохранить черновик"]){
  expect((await editor.getByRole("button",{name,exact:true}).boundingBox()).height,name).toBeLessThanOrEqual(60);
 }
 await page.keyboard.press("Escape");
 await expect(editor).toHaveCount(0);
});
