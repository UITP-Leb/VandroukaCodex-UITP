import { test, expect } from "./support.mjs";

const email=process.env.QA_ORGANIZER_EMAIL;
const password=process.env.QA_ORGANIZER_PASSWORD;
const tripId=process.env.QA_RESPONSIVE_TRIP_ID;
const sections=["calendar","budget","group","settings","chat"];
async function auth(page){
 await page.goto("/ru/auth",{waitUntil:"domcontentloaded"});
 await page.getByRole("button",{name:"Принять",exact:true}).click({timeout:1500}).catch(()=>{});
 await page.getByLabel("Электронная почта",{exact:true}).fill(email);
 await page.getByLabel("Пароль",{exact:true}).fill(password);
 await page.getByRole("button",{name:"Войти",exact:true}).click();
 await page.waitForURL(/\/ru\/(dashboard|onboarding|register)/,{timeout:20000});
}
async function horizontalOverflow(page){
 return page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
}
for(const width of [320,360,390,600,768,820,1024,1025]){
 test("trip workspace sections fit "+width+"px",async({page})=>{
  test.skip(!email||!password||!tripId,"Disposable QA account and trip ID required");
  test.setTimeout(150000);
  await page.setViewportSize({width,height:844});
  await auth(page);
  for(const section of sections){
   const response=await page.goto(`/ru/dashboard/trip/${encodeURIComponent(tripId)}/${section}`,{waitUntil:"domcontentloaded"});
   expect.soft(response?.status()??200,section+" HTTP").toBeLessThan(400);
   await expect(page.locator("body")).not.toBeEmpty();
   expect.soft(await horizontalOverflow(page),section+" global horizontal overflow").toBeLessThanOrEqual(2);
  }
 });
}
for(const width of [320,390,768,820,1024,1025]){
 test("trip menu and Escape behave correctly at "+width+"px",async({page})=>{
  test.skip(!email||!password||!tripId,"Disposable QA account and trip ID required");
  await page.setViewportSize({width,height:844});
  await auth(page);
  await page.goto(`/ru/dashboard/trip/${encodeURIComponent(tripId)}/calendar`,{waitUntil:"domcontentloaded"});
  const menu=page.locator('[aria-controls="trip-workspace-navigation"]');
  const panel=page.locator("#trip-workspace-navigation");
  if(width<=1024){
   await expect(menu).toBeVisible();
   await expect(panel).toHaveAttribute("inert","");
   await menu.click();
   await expect(panel).not.toHaveAttribute("inert","");
   await page.keyboard.press("Escape");
   await expect(panel).toHaveAttribute("inert","");
   await expect(menu).toBeFocused();
  }else{
   await expect(menu).toHaveCount(0);
   await expect(panel).toBeVisible();
  }
 });
}
for(const width of [390,768,820,1024]){
 test("trip chat keeps a way to the other sections at "+width+"px",async({page})=>{
  test.skip(!email||!password||!tripId,"Disposable QA account and trip ID required");
  await page.setViewportSize({width,height:844});
  await auth(page);
  await page.goto(`/ru/dashboard/trip/${encodeURIComponent(tripId)}`,{waitUntil:"domcontentloaded"});
  const menu=page.getByRole("button",{name:"Меню",exact:true}).filter({visible:true});
  await expect(menu).toHaveCount(1);
  await menu.click();
  const budget=page.locator("#trip-workspace-navigation").getByRole("link",{name:"Бюджет"});
  await expect(budget).toBeInViewport();
  await budget.click();
  await expect(page).toHaveURL(/\/budget$/,{timeout:20000});
 });
}
test("calendar has a keyboard-scrollable horizontal week region",async({page})=>{
 test.skip(!email||!password||!tripId,"Disposable QA account and trip ID required");
 await page.setViewportSize({width:390,height:844});
 await auth(page);
 await page.goto(`/ru/dashboard/trip/${encodeURIComponent(tripId)}/calendar`,{waitUntil:"domcontentloaded"});
 const region=page.getByRole("region").filter({has:page.locator('[class*="dayColumn"]')}).first();
 await expect(region).toBeVisible();
 await region.focus();
 await expect(region).toBeFocused();
 const dims=await region.evaluate(el=>({w:el.clientWidth,s:el.scrollWidth}));
 expect(dims.s).toBeGreaterThan(dims.w);
});
test("trip settings tabs are roving-focus keyboard navigable",async({page})=>{
 test.skip(!email||!password||!tripId,"Disposable QA account and trip ID required");
 await page.setViewportSize({width:390,height:844});
 await auth(page);
 await page.goto(`/ru/dashboard/trip/${encodeURIComponent(tripId)}/settings`,{waitUntil:"domcontentloaded"});
 const nav=page.getByRole("tablist");
 await expect(nav).toBeVisible();
 const tabs=nav.getByRole("tab");
 await expect(tabs).toHaveCount(2);
 await tabs.first().focus();
 await page.keyboard.press("ArrowRight");
 await expect(tabs.nth(1)).toHaveAttribute("aria-selected","true");
 await expect(tabs.nth(1)).toBeFocused();
});
test("trip chat composer prevents iOS input zoom at 390px",async({page})=>{
 test.skip(!email||!password||!tripId,"Disposable QA account and trip ID required");
 await page.setViewportSize({width:390,height:844});
 await auth(page);
 await page.goto(`/ru/dashboard/trip/${encodeURIComponent(tripId)}`,{waitUntil:"domcontentloaded"});
 const input=page.locator('textarea').last();
 await expect(input).toBeVisible();
 const font=await input.evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
 expect(font).toBeGreaterThanOrEqual(16);
});
test.describe("calendar on a touch screen",()=>{
 test.skip(({browserName})=>browserName!=="chromium","The finger gesture goes through the Chrome protocol");
 test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
 test("a finger over the day leafs through the days and the buttons are there",async({page})=>{
  test.skip(!email||!password||!tripId,"Disposable QA account and trip ID required");
  await auth(page);
  await page.goto(`/ru/dashboard/trip/${encodeURIComponent(tripId)}/calendar`,{waitUntil:"domcontentloaded"});
  const grid=page.locator('[data-alesya-target="calendar-grid"]');
  const day=grid.locator('[class*="dayDropArea"]').first();
  await expect(day).toBeVisible();
  await expect(page.getByRole("button",{name:"Сегодня",exact:true})).toBeVisible();
  const box=await day.boundingBox();
  const gesture=await page.context().newCDPSession(page);
  const y=box.y+box.height/2;
  const finger=(type,x)=>gesture.send("Input.dispatchTouchEvent",{type,touchPoints:x===undefined?[]:[{x,y}]});
  await finger("touchStart",300);
  for(let x=280;x>=60;x-=20){await finger("touchMove",x);await page.waitForTimeout(16);}
  await finger("touchEnd");
  await expect.poll(()=>grid.evaluate(el=>el.scrollLeft)).toBeGreaterThan(100);
  // Without a mouse the hint of an empty day cannot wait for a hover.
  const hint=grid.locator('[class*="addSlotLabel"],[class*="emptyStateHint"]').first();
  await expect(hint).toHaveCSS("opacity","1");
 });
});
test("a calendar changed by another member is shown as it is and never reported as saved",async({page,request})=>{
 test.skip(!email||!password||!tripId,"Disposable QA account and trip ID required");
 test.setTimeout(120000);
 const api=`${process.env.QA_API_URL}/api`;
 const headers={authorization:`Bearer ${(await (await request.post(`${api}/auth/login`,{data:{email,password}})).json()).accessToken}`};
 const calendar=`${api}/trips/${encodeURIComponent(tripId)}/calendar`;
 const {start_date:startDate}=await (await request.get(`${api}/trips/${encodeURIComponent(tripId)}`,{headers})).json();
 const firstDay=String(startDate).slice(0,10);
 const secondDay=new Date(Date.parse(`${firstDay}T00:00:00Z`)+86400000).toISOString().slice(0,10);
 const event=(name,date,time)=>({id:`cal-manual-live-${name}`,type:"restaurant",title:`Live ${name}`,date,time,lines:[{key:"",fallback:time}]});
 const save=async data=>expect((await request.put(`${calendar}/events`,{headers,data})).ok()).toBe(true);
 const remove=name=>request.delete(`${calendar}/events/cal-manual-live-${name}`,{headers});
 try{
  await save(event("lunch",firstDay,"13:00"));
  await save(event("dinner",firstDay,"19:00"));
  await auth(page);
  await page.goto(`/ru/dashboard/trip/${encodeURIComponent(tripId)}/calendar`,{waitUntil:"domcontentloaded"});
  const card=(name,date)=>page.locator(`[data-date="${date}"]`).getByText(`Live ${name}`,{exact:true});
  const dialog=page.getByRole("dialog");
  const outdated=page.getByText("Календарь уже изменил другой участник",{exact:false});
  const setTime=async time=>{
   await dialog.locator('input[type="time"]').fill(time);
   await dialog.getByRole("button",{name:"Сохранить время",exact:true}).click();
  };
  // Deleted while its window is open.
  await card("lunch",firstDay).click();
  await expect(dialog).toBeVisible();
  await remove("lunch");
  await expect(card("lunch",firstDay)).toHaveCount(0);
  await setTime("14:00");
  await expect(outdated).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(outdated).toHaveCount(0,{timeout:15000});
  // Moved while the new time is on its way: the page has the move before the refusal comes.
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  await page.route("**/calendar/events/batch",async route=>{await held;await route.continue();});
  await card("dinner",firstDay).click();
  await setTime("20:00");
  const refreshed=page.waitForResponse(response=>response.request().method()==="GET"&&/\/calendar(\?|$)/.test(response.url()));
  await save(event("dinner",secondDay,"21:00"));
  await refreshed;
  release();
  await expect(outdated).toBeVisible();
  await expect(card("dinner",secondDay)).toBeVisible();
  await expect(card("dinner",firstDay)).toHaveCount(0);
 }finally{
  await remove("lunch");
  await remove("dinner");
 }
});
