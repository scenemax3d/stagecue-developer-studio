import {chromium} from "playwright";
import {preview} from "vite";
import {readFile,mkdir} from "node:fs/promises";
import {zipSync,unzipSync,strToU8,strFromU8} from "fflate";
import assert from "node:assert/strict";
const dir="packaging/audio-tests";
await mkdir(dir,{recursive:true});
const server=process.argv[2] && process.argv[2]!=="local"?null:await preview({base:"/developer/",preview:{host:"127.0.0.1",port:4217,strictPort:true}});
const target=server?"http://127.0.0.1:4217/developer/":process.argv[2];
const source=process.argv[3];
assert(!source || server,"Run custom file tests on localhost only");
const browser=await chromium.launch({channel:"chrome",headless:!process.env.STUDIO_HEADED,args:["--mute-audio","--enable-unsafe-swiftshader"]});
const p=await browser.newPage({viewport:{width:1440,height:950},serviceWorkers:"block"});
const issues=[];
await p.route("**/*",r=>{
  const url=r.request().url();
  if(url.startsWith("http") && (!url.startsWith(target)||!["GET","HEAD"].includes(r.request().method())||url.includes("private-"))){
    issues.push(url.slice(0,80));return r.abort();
  }
  return r.continue();
});
p.on("pageerror",e=>issues.push(e.message));
p.on("websocket",()=>issues.push("websocket"));
p.setDefaultTimeout(20000);
const wav=await readFile("public/assets/output-test.wav");
const json=x=>strToU8(JSON.stringify(x));
const sample={schemaVersion:"1.0",showId:"private-test",title:"Test",language:"en-US",version:"1",recognition:{},startStateId:"open",
  translations:{"es-ES":{cues:{open:{expectedText:"Hola",speech:[{assetId:"take"}]},end:{expectedText:"Hola"}}}},
  assets:[{type:"audio",id:"take",uri:"assets/private-test.wav"}],states:[
  {id:"open",actor:"Guide",kind:"virtual_line",expectedText:"Welcome",actions:[{type:"text_to_speech",voice:"windows",assetId:"take",text:"Welcome"},{type:"play_audio",assetId:"take"}],nextStateId:"end"},
  {id:"end",actor:"You",kind:"human_line",expectedText:"Hello",actions:[],nextStateId:null}]};
const input=source?await readFile(source):Buffer.from(zipSync({"stagecue.json":json({format:"StageCue",version:1,media:{"assets/private-test.wav":"audio/wav"}}),"show.json":json(sample),"assets/private-test.wav":wav}));
const prefix=source?"scripts/0/":"";
const extract=data=>unzipSync(data,{filter:f=>!f.name.includes("scene/")});
const original=extract(input);
const script=files=>JSON.parse(strFromU8(files[prefix+"show.json"]));
const path=s=>s.assets.find(a=>a.id===s.states[0].actions[0].assetId).uri;
const name=path(script(original)).split("/").pop();
const panel=p.locator(".actionlist .speech-audio").first();
const button=(el,name)=>el.getByRole("button",{name,exact:true});
async function download(el,text,out){
 const event=p.waitForEvent("download",{timeout:120000});
 await button(el,text).click();
 const file=await event;await file.saveAs(dir+"/"+out);
 return readFile(dir+"/"+out);
}
try{
 await p.goto(target);
 await p.evaluate(()=>window.speechSynthesis?.getVoices().length);
 await p.locator("input[accept='.srs']").setInputFiles(source || {name:"sample.srs",mimeType:"application/zip",buffer:input});
 await p.locator("a[href='#editor']").click({timeout:90000});
 await panel.getByText(name,{exact:true}).waitFor();
 assert.equal(await p.getByText("ElevenLabs character voice ID").count(),0);
 await panel.screenshot({path:dir+"/panel.png"});
 await p.evaluate(()=>{document.addEventListener("playing",()=>window.played=true,true);
   const Play=HTMLMediaElement.prototype.play;
   HTMLMediaElement.prototype.play=function(){this.addEventListener("playing",()=>window.played=true);return Play.call(this)}});
 await button(panel,"Preview").click();
 await p.waitForFunction(()=>window.played);
 if(await button(panel,"Stop preview").isVisible())await button(panel,"Stop preview").click();
 assert(Buffer.from(original[prefix+path(script(original))]).equals(await download(panel,"Download","original")));
 const file=panel.locator("input[type=file]");
 await file.setInputFiles({name:"bad.mp3",mimeType:"audio/mpeg",buffer:Buffer.from("invalid")});
 await panel.getByRole("alert").waitFor();
 await panel.getByText(name,{exact:true}).waitFor();
 const chooser=p.waitForEvent("filechooser");
 await button(panel,"Replace").click();
 await (await chooser).setFiles({name:"private-replacement.wav",mimeType:"audio/wav",buffer:wav});
 await panel.getByText("private-replacement.wav").waitFor();
 assert(wav.equals(await download(panel,"Download","new.wav")));
 await button(p,"Save adventure").click();
 await p.locator(".statusmsg").filter({hasText:"Saved in this browser"}).waitFor();
 const out=extract(await download(p,"Export Adventure File","result.srs"));
 assert(wav.equals(Buffer.from(out[prefix+path(script(out))])));
 for(const [key,value] of Object.entries(original)){
   if(key.includes("/assets/") && key!==prefix+path(script(original))) assert(Buffer.from(value).equals(Buffer.from(out[key])));
 }
 await p.reload();
 await panel.getByText("private-replacement.wav").waitFor();
 const undo=button(p,"Undo"),redo=button(p,"Redo");
 await undo.click();
 await panel.getByText(name,{exact:true}).waitFor();
 await p.keyboard.press("Control+y");
 await panel.getByText("private-replacement.wav").waitFor();
 await button(panel,"Use live voice").click();
 await panel.getByText("Generated live").waitFor();
 await button(p,"Save adventure").click();
 await p.locator(".statusmsg").filter({hasText:"Saved in this browser"}).waitFor();
 await p.reload();
 const restore=panel.getByRole("button",{name:/Restore previous recording.*private-replacement/});
 await restore.click();
 await panel.getByText("private-replacement.wav").waitFor();
 await p.keyboard.press("Control+z");
 await restore.waitFor();
 await button(p,"Save adventure").click();
 await p.locator(".statusmsg").filter({hasText:"Saved in this browser"}).waitFor();
 await p.reload();
 await redo.click();
 await panel.getByText("private-replacement.wav").waitFor();
 await undo.click();
 await restore.waitFor();
 console.log("Recording restoration and undo/redo across saves and reloads passed");
 assert.equal(await button(panel,"Download").count(),0);
 await button(panel,"Add recording").waitFor();
 await p.evaluate(()=>{
   const synth = window.speechSynthesis;
   const speak = synth.speak.bind(synth);
   synth.speak = u=>{
     window.deviceVoice=u.voice?.localService;
     u.addEventListener("start",()=>window.started=true);
     speak(u);
   };
 });
 await button(panel,"Preview").click();
 await p.waitForFunction(()=>window.started || document.querySelector(".actionlist .speech-audio [role=alert]"));
 if(await p.evaluate(()=>window.started)){
   assert.equal(await p.evaluate(()=>window.deviceVoice),true);
   if(await button(panel,"Stop preview").isVisible())await button(panel,"Stop preview").click();
   console.log("Live preview started with a local device voice");
 }else{
   assert.match(await panel.getByRole("alert").innerText(),/No local voice/);
   console.log("No device voice available. Local-only fallback message passed");
 }
 await panel.locator("select").selectOption({label:"private-replacement.wav"});
 await panel.getByText("private-replacement.wav").waitFor();
 if(!source){
   const audio=p.locator(".actionlist .speech-audio").nth(1);
   await audio.getByText(name,{exact:true}).waitFor();
   await p.locator("summary").filter({hasText:"Adventure translations"}).click();
   const translation=p.locator("details .speech-audio").first();
   await translation.getByText(name,{exact:true}).waitFor();
   await translation.locator("input[type=file]").setInputFiles({name:"private-spanish.wav",mimeType:"audio/wav",buffer:wav});
   await translation.getByText("private-spanish.wav").waitFor();
   await button(translation,"Use live voice").click();
   await translation.getByRole("button",{name:/Restore previous recording.*private-spanish/}).click();
   await translation.getByText("private-spanish.wav").waitFor();
   await panel.getByText("private-replacement.wav").waitFor();
   await audio.getByText(name,{exact:true}).waitFor();
   console.log("Translated and shared recordings remain independent");
 }
 await p.setViewportSize({width:390,height:844});
 await panel.screenshot({path:dir+"/phone.png"});
 assert.deepEqual(issues,[]);
 console.log("Preview, byte checks, invalid file, replace, save, export, reload and live mode passed");
} catch(e){console.log((await panel.innerText({timeout:1500}).catch(()=>"no panel")).slice(0,350),issues.slice(0,3));throw e}
finally{await browser.close();server?.httpServer.close()}
