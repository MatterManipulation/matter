import type { BrowserWindow, WebContents } from "electron";

/** What a quark that holds another's page meets, over the real engine
 * (`placement-slots.tsx`): the first window is the page's owner, which
 * shows it; the second, a holder, draws it in a preview out of sight or in
 * a pane it then drops. */
export async function holder(options: {
  window: BrowserWindow;
  guest: WebContents;
  /** A picture of the page, as its quark asks for one. */
  capture(): Promise<unknown>;
}) {
  const { window, guest } = options;
  const host = window.webContents;
  const js = <T>(code: string): Promise<T> => host.executeJavaScript(code);
  const page = <T>(code: string): Promise<T> => guest.executeJavaScript(code);
  window.show();
  window.focus();
  host.focus();
  /** Matter's window has the system's focus, so a focus in it is heard. */
  const windowFocused = () =>
    js(
      "new Promise(done=>{if(document.hasFocus())return done(true);addEventListener('focus',()=>done(true),{once:true});setTimeout(()=>done(false),2000)})",
    );
  const frames = (count = 2) => js(`fixture.frames(${count})`);
  const owner = "document.getElementById('settings')";

  // The owner's window is put away, as under a window maximized over it: a
  // holder's preview keeps the page drawn out of sight, and gets its picture.
  await js(`${owner}.hidden=true;fixture.update({layouts:201});1`);
  await js("fixture.update({second:true,secondOutOfSight:true});1");
  await frames(3);
  const covered = {
    picture: await options.capture(),
    // The owner's place still holds the page, though its window is away.
    ownerSays: await js<string>(`${owner}.textContent`),
  };
  await js("fixture.update({second:false,secondOutOfSight:false});1");
  await js(`${owner}.hidden=false;fixture.update({layouts:202});1`);
  await frames(3);

  /** Where the keys go: Matter's element with the focus, or the page. */
  const keys = async () => {
    await page("window.typed='';addEventListener('keydown',e=>{typed+=e.key},{once:true});1");
    await js(
      "window.typed='';document.addEventListener('keydown',e=>{typed+=(e.target.id||e.target.tagName)+':'+e.key},{once:true});1",
    );
    host.sendInputEvent({ type: "keyDown", keyCode: "q" });
    host.sendInputEvent({ type: "keyUp", keyCode: "q" });
    await frames();
    return {
      active: await js<string>("document.activeElement.id||document.activeElement.tagName"),
      matter: await js<string>("window.typed"),
      page: await page<string>("window.typed"),
    };
  };
  /** The person presses into the page where the holder's pane draws it. */
  const pressPage = async () => {
    // Once the page is drawn over the pane, where the press lands.
    const at = await js<{ x: number; y: number }>(
      "new Promise(done=>{const t0=performance.now();const check=()=>{const r=document.querySelector('#marketplace .slot').getBoundingClientRect();const p=document.querySelector('.matter-web-page').getBoundingClientRect();if((Math.abs(r.x-p.x)<1&&Math.abs(r.y-p.y)<1&&p.width>0)||performance.now()-t0>2000)done({x:r.x,y:r.y});else requestAnimationFrame(check)};check()})",
    );
    await frames(3);
    // The guest says so once its own focus arrives; a press that missed never
    // does. Heard from before the press: Electron's focus traffic between the
    // window and the guest can bring its focus and take it again within a
    // millisecond, before anything asked after the press could listen.
    await page(
      "window.pressFocused=new Promise(done=>addEventListener('focus',()=>done(true),{once:true}));1",
    );
    for (const type of ["mouseDown", "mouseUp"] as const)
      host.sendInputEvent({
        type,
        x: Math.round(at.x + 60),
        y: Math.round(at.y + 60),
        button: "left",
        clickCount: 1,
      });
    return page<boolean>(
      "Promise.race([pressFocused,new Promise(done=>setTimeout(()=>done(document.hasFocus()),2000))])",
    );
  };
  /** The holder had the keys at `from`, then a pane of its took them into the page. */
  const used = async (from = "other") => {
    await windowFocused();
    await js(`fixture.update({second:true});document.getElementById('${from}').focus();1`);
    await frames(6);
    const inPage = await pressPage();
    // Electron's own focus traffic after a press, between the window and its
    // guest, settles before the holder acts, as a person's next step does:
    // Matter's page has the guest focused, then some frames go by.
    await js(
      "new Promise(done=>{const held=()=>document.activeElement?.tagName==='WEBVIEW';if(held())return done(true);document.addEventListener('focusin',()=>held()&&done(true));setTimeout(()=>done(false),2000)})",
    );
    await frames(10);
    return inPage;
  };

  // The holder drops its pane with the keys in the page: they go back to the
  // holder's control that had them, not to the page now in the owner's window.
  const inPage = await used();
  await js("fixture.update({second:false});1");
  await frames(3);
  const dropped = { inPage, ...(await keys()) };

  // The same with the owner's window put away, as under the holder maximized.
  await js(`${owner}.hidden=true;fixture.update({layouts:203});1`);
  const inPageAway = await used();
  await js("fixture.update({second:false});1");
  await frames(3);
  const droppedAway = { inPage: inPageAway, ...(await keys()) };
  await js(`${owner}.hidden=false;fixture.update({layouts:204});1`);

  // The control the keys were at went with the pane: they go to the
  // holder's window, never to nothing.
  await js("fixture.update({paneBar:true});1");
  const inPageBar = await used("pane-bar");
  await js("fixture.update({second:false,paneBar:false});1");
  await frames(3);
  const barGone = {
    inPage: inPageBar,
    ...(await keys()),
    window: await js<string>(
      "document.activeElement.closest('[data-window-id]')?.dataset.windowId",
    ),
  };

  // The control they were at can't take them back now: the window's title has them.
  const inPageOff = await used();
  await js("document.getElementById('other').disabled=true;fixture.update({second:false});1");
  await frames(3);
  const unable = {
    inPage: inPageOff,
    ...(await keys()),
    window: await js<string>(
      "document.activeElement.closest('[data-window-id]')?.dataset.windowId",
    ),
  };
  await js("document.getElementById('other').disabled=false;1");

  // A press on the holder's own control takes the keys, and the pane goes
  // right after: the keys stay with that control.
  const inPagePress = await used();
  await js(
    "document.getElementById('other').addEventListener('mousedown',()=>{setTimeout(()=>fixture.update({second:false}))},{once:true});1",
  );
  const other = await js<{ x: number; y: number }>(
    "(()=>{const r=document.getElementById('other').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()",
  );
  for (const type of ["mouseDown", "mouseUp"] as const)
    host.sendInputEvent({
      type,
      x: Math.round(other.x),
      y: Math.round(other.y),
      button: "left",
      clickCount: 1,
    });
  await frames(4);
  const pressed = { inPage: inPagePress, ...(await keys()) };
  return { covered, dropped, droppedAway, barGone, unable, pressed };
}
