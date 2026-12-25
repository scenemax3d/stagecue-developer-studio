import {chromium} from "playwright";
import {preview} from "vite";
import {zipSync,strToU8} from "fflate";
import assert from "node:assert/strict";
const [url,custom]=process.argv.slice(2);
const server=!url || url==="local"?await preview({base:"/developer/",preview:{host:"127.0.0.1",port:4221,strictPort:true}}):null;
assert(!custom || server);
const target=server?"http://127.0.0.1:4221/developer/":url;
const browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-swiftshader"]});
const page=await browser.newPage({serviceWorkers:"block"});
page.setDefaultTimeout(60000);
const issues=[];
page.on("pageerror",e=>issues.push(e.message));
await page.route("**/*",r=>{
 const u=r.request().url();
 if (u.startsWith("http") && (!u.startsWith(target)||!["GET","HEAD"].includes(r.request().method()))) {
  issues.push(u.slice(0,65));return r.abort();
 }
 return r.continue();
});
const json=x=>strToU8(JSON.stringify(x));
function pack(id,version,count=2){
 const files={"stagecue.json":json({format:"StageCue",version:2,title:"Shared title",active:0,scriptCount:count})};
 for(let i=0;i<count;i++){
   const prefix="scripts/"+i+"/";
   files[prefix+"stagecue.json"]=json({format:"StageCue",version:1,media:{}});
   files[prefix+"show.json"]=json({schemaVersion:"1.0",showId:id+"-"+i,title:"Role "+i,
    collection:{id,title:"Shared title"},language:"en-US",version,recognition:{},assets:[],startStateId:"one",
    states:[{id:"one",actor:"You",kind:"human_line",expectedText:"Version "+version,actions:[],nextStateId:null}]});
 }
 return {name:"story.srs",mimeType:"application/zip",buffer:Buffer.from(zipSync(files))};
}
async function load(file){
 await page.locator("input[accept='.srs']").setInputFiles(file);
 await page.locator("a[href='#editor']").waitFor();
 assert.equal(await page.locator("header nav a[href='#home'], header .help-menu").count(),0);
 await page.locator("header .brand").click();
 await page.locator(".developer-library").waitFor();
}
const library=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("stagecue.projects")));
const cards=()=>page.locator(".library-scene").count();
try{
 await page.goto(target);
 await page.locator(".developer-library").waitFor();
 assert.equal(await page.locator("header nav, header .help-menu").count(),0);
 await page.locator("header .settings-trigger").waitFor();
 await page.getByRole("button",{name:"Open scene file",exact:true}).waitFor();
 for (const [name,host] of [["Abartza portal","abartza.com"],["Stagecue home","stagecue.abartza.com"]]){
   const link=page.getByRole("link",{name,exact:true});
   assert.equal(await link.getAttribute("href"),"https://"+host+"/?lang=en");
   assert.equal(await link.getAttribute("target"),"_blank");
 }
 const first=custom||pack("demo","1");
 await load(first);
 const before=await library();
 const id=before[0].collection.id;
 assert.equal(before.length,2);
 await load(first);
 const after=await library();
 assert.equal(await cards(),1);
 assert.equal(after.length,2);
 assert.equal(after[0].collection.id,id);
 console.log("Repeated two-role import kept one adventure and two roles");
 if(!custom){
   await load(pack("demo","2",1));
   assert.equal((await library()).length,1);
   assert.equal((await library())[0].version,"2");
   await load(pack("other","1"));
   assert.equal(await cards(),2);
   await page.locator("input[accept='.srs']").setInputFiles({name:"story.srs",mimeType:"application/zip",buffer:Buffer.from("broken")});
   await page.locator(".stagecue-files [role=alert]").waitFor();
   assert.equal((await library()).length,3);
   console.log("Changed role count replaced, unrelated same-name scene and invalid import protected");
 }
 await page.evaluate(()=>{
   const key="stagecue.projects";
   const list=JSON.parse(localStorage.getItem(key));
   const copy=structuredClone(list.filter(s=>s.collection.id===list[0].collection.id));
   for(const s of copy){
     s.showId=crypto.randomUUID();s.collection.id="previous";
     s.collection.added.at="2024-01-01T00:00:00.000Z";
     s.states[0].expectedText="old edits";
   }
   localStorage.setItem(key,JSON.stringify([...copy,...list]));
   localStorage.removeItem("stagecue.imports-v2");
 },undefined);
 await page.reload();
 await page.locator(".removed-scenes summary").waitFor();
 assert.equal(await cards(),custom?1:2);
 assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem("stagecue.removedScenes"))),["previous"]);
 assert((await library()).some(s=>s.states[0].expectedText==="old edits"));
 assert.deepEqual(issues,[]);
 console.log("Previous duplicates archived with edits intact");
}finally{await browser.close();server?.httpServer.close()}
