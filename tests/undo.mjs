import {chromium} from "playwright";
import {preview} from "vite";
import assert from "node:assert/strict";
const server=process.argv[2]?null:await preview({base:"/developer/",preview:{host:"127.0.0.1",port:4214,strictPort:true}});
const url=process.argv[2]||"http://127.0.0.1:4214/developer/";
const browser=await chromium.launch({channel:"chrome"});
const p=await browser.newPage();
const issues=[];
p.on("pageerror",e=>issues.push(e.message));
p.on("request",r=>{if(r.url().startsWith("http")&&(!r.url().startsWith(url)||r.method()!=="GET"))issues.push(r.url())});
p.setDefaultTimeout(7000);
const button=name=>p.getByRole("button",{name,exact:true});
const click=name=>button(name).click();
const input=p.locator("#scene-title");
const key=k=>p.keyboard.press(k);
const count=async n=>assert.equal(await p.locator(".editcue").count(),n);
async function save(){
 await click("Save adventure");
 await p.locator(".statusmsg").filter({hasText:"Saved in this browser"}).waitFor();
}
try {
 await p.goto(url);
 await click("New adventure");
 await input.click();
 await key("End");
 const before=await input.inputValue();
 await input.pressSequentially(" four");
 await key("Control+z");
 assert.equal(await input.inputValue(),before);
 await key("Control+Shift+z");
 assert.equal(await input.inputValue(),before+" four");
 await click("Add cue");
 await count(2);
 await click("Move up");
 await click("Remove cue");
 await count(1);
 await save();
 await p.reload();
 await click("Undo");
 await count(2);
 await click("Undo");
 assert.equal(await p.locator(".editcue.current .num").innerText(),"02");
 await click("Undo");
 await count(1);
 await click("Redo");
 await count(2);
 await input.fill("new branch");
 assert(await button("Redo").isDisabled());
 for(let i=0;i<102;i++){
   await input.fill("Revision "+i);
   await input.blur();
 }
 await save();
 await p.reload();
 await p.locator('.editor[aria-busy="false"]').waitFor();
 assert.equal(await input.inputValue(),"Revision 101");
 for(let i=0;i<100;i++)await key("Control+z");
 assert.equal(await input.inputValue(),"Revision 1");
 assert(await button("Undo").isDisabled());
 for(let i=0;i<100;i++)await key("Control+y");
 assert.equal(await input.inputValue(),"Revision 101");
 assert(await button("Redo").isDisabled());
 assert.deepEqual(issues,[]);
 console.log("Typing groups, cue order/deletion, branching, exactly 100 undo and 100 redo after reload passed");
} catch(error){
 console.log((await p.locator("body").innerText()).slice(0,380),issues.slice(0,3));throw error;
} finally {await browser.close();server?.httpServer.close()}
