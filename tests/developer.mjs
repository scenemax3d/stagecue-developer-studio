import {chromium} from "playwright";
import {zipSync,strToU8,unzipSync} from "fflate";
import {readFile, mkdir, writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {preview} from "vite";
import assert from "node:assert/strict";
const [url,wav,srs] = process.argv.slice(2);
const dir = process.env.TEST_DIR || "packaging/browser-tests";
await mkdir(dir,{recursive:true});
const server = !url || url==="local" ? await preview({base:"/developer/",preview:{host:"127.0.0.1",port:4218,strictPort:true}}) : null;
const target = server?"http://127.0.0.1:4218/developer/":url;
const speech = wav && wav!=="-";
const browser = await chromium.launch({channel:"chrome",args:["--mute-audio","--enable-unsafe-swiftshader","--use-fake-device-for-media-stream",...(speech?["--use-file-for-fake-audio-capture="+resolve(wav)]:[])]});
const context = await browser.newContext({permissions:["microphone"],acceptDownloads:true});
const page=await context.newPage();
const leaks=[], errors=[];
context.on("request",r=>{
 if(!r.url().startsWith("http"))return;
 if(!r.url().startsWith(target) || !["GET","HEAD"].includes(r.method()) || r.postDataBuffer() || r.url().includes("canary")) leaks.push([r.method(),new URL(r.url()).pathname]);
});
page.on("response",r=>{if(r.status()>=400)console.log(r.status(),r.url().slice(0,120))});
page.on("pageerror", e=>errors.push(e.message));
page.on("websocket",()=>leaks.push("socket"));
page.on("console",m=>{if(m.type()==="error") console.log(m.text().slice(0,180))});
page.setDefaultTimeout(15000);
const json=value=>strToU8(JSON.stringify(value));
const show={schemaVersion:"1.0",showId:"canary-private",title:"Local canary",version:"1",language:"en-US",recognition:{provider:"browser"},startStateId:"first",assets:[{id:"reply",type:"audio",uri:"assets/canary.wav"}],states:[
 {id:"first",kind:"human_line",actor:"Host",expectedText:"Good morning my friend. Welcome to the theater.",actions:[],nextStateId:"second"},
 {id:"second",kind:"virtual_line",actor:"Guest",expectedText:"A reply",actions:[{type:"play_audio",assetId:"reply"}],nextStateId:"last"},
 {id:"last",kind:"human_line",actor:"Host",expectedText:"Good night.",actions:[],nextStateId:null}]};
try {
 await page.goto(target);
 await page.locator(".developer-library").waitFor();
 const buffer=Buffer.from(zipSync({"stagecue.json":json({format:"StageCue",version:1,media:{"assets/canary.wav":"audio/wav"}}),"show.json":json(show),"assets/canary.wav":await readFile(speech?wav:"public/assets/output-test.wav")}));
 await page.locator("input[accept='.srs']").setInputFiles(srs||{name:"canary.srs",mimeType:"application/zip",buffer});
 await page.locator("a[href='#editor']").waitFor();
 assert.equal(await page.locator("option[value=browser]").count(),0);
 if(speech){
   await page.getByRole("button",{name:"Play",exact:true}).first().click({timeout:60000});
   await page.locator(".stage-speaker[aria-label='VIRTUAL PARTNER']").waitFor({timeout:60000});
   await page.getByRole("button",{name:"Pause",exact:true}).first().click();
   await page.getByRole("button",{name:"Stop rehearsal",exact:true}).click();
   console.log("playback", (await page.locator("body").innerText()).slice(0,230));
 }
 await page.locator("a[href='#editor']").click();
 for(const [name,file] of [["Export Adventure File","story.srs"],["Export standalone HTML","story.html"],["Export itch.io ZIP","story.zip"]]){
   const button = page.getByRole("button",{name,exact:true});
   const download=Promise.race([page.waitForEvent("download",{timeout:120000}),page.locator(".stagecue-files [role=alert]").waitFor({timeout:120000}).then(async()=>{throw Error(await page.locator(".stagecue-files [role=alert]").innerText())})]);
   await button.click();
   const result=await download;
   await result.saveAs(dir+"/"+file);
   console.log("Saved",file);
 }
 const archive=unzipSync(await readFile(dir+"/story.zip"));
 assert(archive["index.html"]);
 for(const [path,data] of Object.entries(archive)){
   assert(/^(index.html|data\/\d+\.bin)$/.test(path));
   await mkdir(dir+"/itch/data",{recursive:true});
   await writeFile(dir+"/itch/"+path,data);
 }
 await page.reload();
 await page.locator("a[href='#home']").first().click();
 await page.locator(".library-scene").first().waitFor();
 assert.deepEqual(leaks,[]);assert.deepEqual(errors,[]);
 console.log("Local library restored, no project requests or sockets");
} catch(error){
 console.log("UI",(await page.locator("body").innerText()).slice(0,570),errors,leaks);
 throw error;
} finally {await browser.close();server?.httpServer.close();}
