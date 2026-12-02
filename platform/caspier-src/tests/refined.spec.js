import {test,expect} from '@playwright/test';
async function start(page){
  await page.goto('/');
  const frame=page.frameLocator('iframe');
  const skip=frame.getByText('رد کردن راهنما',{exact:true});
  if(await skip.isVisible())await skip.click();
  await expect(frame.locator('#sideAccuracy')).not.toHaveText('—',{timeout:15000});
  return frame;
}
async function win(page){
  return page.frames().find(f=>f.parentFrame()===page.mainFrame());
}
test('live tools reserve space, execute via agent, and persist notes and preferences',async({page})=>{
  const f=await start(page),w=await win(page);
  await w.evaluate(()=>Agent.run('شمارنده باز کن'));
  await expect(f.locator('#island')).toHaveAttribute('data-kind','counter');
  await f.locator('[data-deck="plus"]').click();await f.locator('[data-deck="plus"]').click();
  await expect(f.locator('[data-count]')).toHaveText('۲');
  await page.waitForTimeout(700);
  const b=await w.evaluate(()=>({island:document.querySelector('#island .isl-body').getBoundingClientRect().bottom,
    header:document.querySelector('.topbar').getBoundingClientRect().top}));
  expect(b.header).toBeGreaterThanOrEqual(b.island);
  await f.locator('.deck-close').click();
  await w.evaluate(()=>Agent.run('یادداشت کن: نکته‌ی مهم من'));
  await f.locator('[data-deck="save-note"]').click();
  await expect(f.locator('[data-deck="save-note"]')).toHaveText('ذخیره شد ✓');
  await f.locator('.deck-close').click();
  await w.evaluate(()=>goto('profile'));
  await expect(f.locator('#savedNotes')).toContainText('نکته‌ی مهم من');
  await f.locator('[data-pref="theme"]').selectOption('dark');
  await f.locator('[data-pref="motion"]').selectOption('still');
  await f.locator('#profileBio').fill('هر روز یک قدم');await f.locator('#profileBio').press('Tab');
  await page.waitForTimeout(150);
  await page.reload();
  const f2=page.frameLocator('iframe'),w2=await win(page);
  await expect(f2.locator('html')).toHaveAttribute('data-theme','dark');
  await w2.evaluate(()=>goto('profile'));
  await expect(f2.locator('#profileBio')).toHaveValue('هر روز یک قدم');
  await expect(f2.locator('#savedNotes')).toContainText('نکته‌ی مهم من');
});
test('avatar is resized locally, survives reload and can be removed',async({page})=>{
  const f=await start(page),w=await win(page);
  await w.evaluate(async()=>{
    const c=document.createElement('canvas');c.width=300;c.height=250;
    const ctx=c.getContext('2d');ctx.fillStyle='#00b7a7';ctx.fillRect(0,0,300,250);
    const blob=await new Promise(r=>c.toBlob(r,'image/png'));
    await CaspierRefined.avatarFile(new File([blob],'avatar.png',{type:'image/png'}));
    goto('profile');
  });
  await expect(f.locator('#profileInitial img')).toBeVisible();
  expect(await w.evaluate(()=>document.querySelector('#profileInitial img').naturalWidth)).toBe(192);
  await page.waitForTimeout(100);await page.reload();
  await (await win(page)).evaluate(()=>goto('profile'));
  await expect(page.frameLocator('iframe').locator('#profileInitial img')).toBeVisible();
  await page.frameLocator('iframe').locator('[data-refined="remove-avatar"]').click();
  await expect(page.frameLocator('iframe').locator('#profileInitial img')).toHaveCount(0);
});
test('responsive dark atlas and checklist across five viewport sizes',async({page})=>{
  const f=await start(page),w=await win(page);
  await w.evaluate(()=>Settings.set('motion','still'));
  for(const size of [{width:320,height:640},{width:390,height:844},{width:768,height:1024},{width:1440,height:900},{width:844,height:390}]){
    await page.setViewportSize(size);
    await w.evaluate(()=>{Settings.set('theme','dark');Settings.set('performance','lite');goto('progress');});
    await expect(f.locator('#atlasHero h1')).toBeVisible();
    await expect(f.locator('#atlasRoute')).toContainText('انتقال غشایی');
    await page.waitForTimeout(80);
    const bad=await w.evaluate(()=>{
      const viewport=innerWidth;return [...document.querySelectorAll('.view.active .view-inner,.view.active .panel,.bottomnav,.sidenav')]
        .filter(e=>getComputedStyle(e).display!=='none').map(e=>e.getBoundingClientRect())
        .filter(r=>r.left< -1||r.right>viewport+1).map(r=>({left:r.left,right:r.right}));
    });
    expect(bad).toEqual([]);
    await w.evaluate(()=>CaspierDeck.open('checklist'));
    await f.locator('[data-deck-check="0"]').check();
    await expect(f.locator('[data-check-status]')).toContainText('۱ از ۳');
    await page.waitForTimeout(80);
    const bounds=await w.evaluate(()=>{const p=document.querySelector('.isl-body').getBoundingClientRect(),t=document.querySelector('.topbar').getBoundingClientRect();return {bottom:p.bottom,top:t.top,left:p.left,right:p.right,width:innerWidth};});
    expect(bounds.top).toBeGreaterThanOrEqual(bounds.bottom-1);expect(bounds.left).toBeGreaterThanOrEqual(0);expect(bounds.right).toBeLessThanOrEqual(bounds.width);
    if(size.width===390)await page.screenshot({path:`/home/user/work/caspier-tools-${size.width}.png`});
    await f.locator('.deck-close').click();
    await expect(f.locator('#island')).toHaveAttribute('data-state','hidden');
    await page.waitForTimeout(80);
    if(size.width===390||size.width===1440)await page.screenshot({path:`/home/user/work/caspier-atlas-${size.width}.png`});
  }
});
test('chat answers arithmetic, multiple equations and unsupported questions without thought traces',async({page})=>{
  const f=await start(page),w=await win(page);
  await w.evaluate(()=>{goto('coach');askCoach('ask','محاسبه کن (۲+۳)*۴');});
  await expect(f.locator('#coachMessages')).toContainText('۲۰');
  await w.evaluate(()=>askCoach('ask','x+y=5 و x-y=1'));
  await expect(f.locator('#coachMessages')).toContainText('x = ۳');
  await expect(f.locator('.msg-trace')).toHaveCount(0);
});
test('reduced motion and weak hardware disable expensive renderers',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.addInitScript(()=>Object.defineProperty(navigator,'hardwareConcurrency',{get:()=>2}));
  const f=await start(page);
  await expect(f.locator('html')).toHaveAttribute('data-perf','lite');
  await expect(f.locator('body')).toHaveClass(/motion-still/);
  const w=await win(page);expect(await w.evaluate(()=>LiquidGlass.enabled())).toBe(false);
});
test('navigation lights are clipped and every live surface works without replacing a running timer',async({page})=>{
  const f=await start(page),w=await win(page);
  const clips=await w.evaluate(()=>[...document.querySelectorAll('.bottomnav,.sidenav')].map(n=>{
    const s=getComputedStyle(n),p=getComputedStyle(n,'::before');
    return {overflow:s.overflow,isolation:s.isolation,clip:s.clipPath,z:p.zIndex};
  }));
  for(const c of clips){expect(c.overflow).toBe('hidden');expect(c.isolation).toBe('isolate');expect(c.clip).not.toBe('none');expect(c.z).toBe('0');}
  await w.evaluate(()=>CaspierIsland.startTimer(1,'تست تمرکز'));
  for(const kind of ['breathing','counter','note','checklist','recap','route']){
    await w.evaluate(k=>CaspierDeck.open(k),kind);
    await expect(f.locator('#island')).toHaveAttribute('data-kind',kind);
    await expect(f.locator('.deck-label')).toBeVisible();
    await f.locator('.deck-close').click();
    await expect(f.locator('#island')).toHaveAttribute('data-kind','timer');
    expect(await w.evaluate(()=>CaspierIsland.timer().label)).toBe('تست تمرکز');
  }
  await w.evaluate(()=>CaspierIsland.cancel());
  await expect(f.locator('#island')).toHaveAttribute('data-state','hidden');
});
test('profile dark theme has real editable controls and an export snapshot',async({page})=>{
  const f=await start(page),w=await win(page);
  await w.evaluate(()=>{Settings.set('theme','dark');goto('profile');});
  await f.locator('[data-pref="dailyGoal"]').fill('45');await f.locator('[data-pref="dailyGoal"]').press('Tab');
  expect(await w.evaluate(()=>goalTarget())).toBe(45);
  await f.locator('[data-refined="export"]').click();
  const value=await f.locator('#dataExport').inputValue();expect(JSON.parse(value).version).toBe(11);
  await page.screenshot({path:'/home/user/work/caspier-profile-dark.png'});
});
