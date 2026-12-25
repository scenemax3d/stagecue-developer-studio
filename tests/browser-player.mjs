import {chromium} from "playwright";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const dir=process.env.TEST_DIR || "packaging/browser-tests";
const standalone=process.argv.includes("--html");
const stage=process.argv.includes("--stage");
const server=createServer(async (req,res)=>{
 const path=req.url==="/"?"index.html":req.url.slice(1);
 if (!/^(index.html|data\/\d+\.bin)$/.test(path)) return res.writeHead(404).end();
 res.setHeader("Content-Type",path.endsWith(".html")?"text/html":"application/octet-stream");
 res.end(await readFile(dir+"/itch/"+path));
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const origin="http://127.0.0.1:"+server.address().port+"/";
const browser=await chromium.launch({channel:"chrome",args:["--mute-audio","--enable-unsafe-swiftshader","--use-fake-device-for-media-stream","--use-file-for-fake-audio-capture="+resolve(process.env.TEST_AUDIO||"packaging/line.wav")]});
const context=await browser.newContext({permissions:["microphone"],offline:standalone});
const page=await context.newPage();
let issues=[];
page.on("pageerror",e=>issues.push(e.message));
page.on("console",m=>{if(m.type()==="error")console.log(m.text().slice(0,140))});
page.on("websocket",()=>issues.push("socket"));
context.on("request",r=>{if(r.url().startsWith("http") && (standalone||!r.url().startsWith(origin)||r.method()!=="GET"))issues.push(r.url().slice(0,94))});
try{
 await page.goto(standalone?pathToFileURL(resolve(dir+"/story.html")).href:origin);
 await page.locator("#start").click({timeout:20000});
 await page.waitForFunction(()=>!document.querySelector("#start")?.disabled);
 if(await page.locator("#start").isVisible())await page.locator("#start").click();
 const f=page.frameLocator("iframe");
 await f.locator("#feedback").filter({hasText:"Sound detected"}).waitFor({timeout:15000});
 await f.locator("nav button").first().click();
 await f.locator("#turn").waitFor({timeout:90000});
 if(stage){
   await f.frameLocator("iframe").locator("canvas").waitFor();
   await f.locator("button#next").press("Space");
 }else await f.locator(".match-heard").first().waitFor({timeout:30000});
 await f.locator('#caption[data-your-turn="false"]').waitFor({timeout:30000});
 console.log("Partner handoff",standalone?"file":"zip", stage?"with stage":"by voice");
 assert.deepEqual(issues,[]);
} catch(error){
 for(const frame of page.frames()) console.log((await frame.locator("body").innerText({timeout:2000}).catch(()=>"")).slice(0,156));
 console.log(issues);throw error;
}finally{await browser.close();server.close()}
