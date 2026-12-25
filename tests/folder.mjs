import {chromium} from "playwright";
import {preview} from "vite";
import assert from "node:assert/strict";
import {unzipSync,strFromU8} from "fflate";
const server=process.argv[2]?null:await preview({base:"/developer/",preview:{host:"127.0.0.1",port:4219,strictPort:true}});
const url=process.argv[2]||"http://127.0.0.1:4219/developer/";
const browser=await chromium.launch({channel:"chrome"});
const bad=[];
async function open(support=true) {
  const page=await browser.newPage();
  page.setDefaultTimeout(9000);
  page.on("pageerror",e=>bad.push(e.message));
  page.on("request",r=>{if(r.url().startsWith("http")&&(!r.url().startsWith(url)||r.method()!=="GET"||r.url().includes("Secret")))bad.push(r.url())});
  // Test real writable Chrome handles in an isolated filesystem without automating the OS prompt.
  await page.addInitScript(support=>{
    window.showDirectoryPicker=support?async()=> (await navigator.storage.getDirectory()).getDirectoryHandle("Stories",{create:true}):undefined;
    window.folder=()=>window.showDirectoryPicker();
  },support);
  await page.goto(url);
  await page.locator(".developer-library").waitFor();
  return page;
}
const click=(p,name)=>p.getByRole("button",{name,exact:true}).click();
async function save(p,title){
  await p.locator("#scene-title").fill(title);
  await click(p,"Save adventure");
  await p.locator(".statusmsg").filter({hasText:/Saved .* in Stories/}).waitFor().catch(async e=>{console.log(await p.locator(".statusmsg").textContent());throw e});
}
try{
  const page=await open();
  await click(page,"Choose save folder");
  await page.getByText("Stories",{exact:true}).waitFor();
  await click(page,"New adventure");
  await save(page,"Secret");
  await page.reload();
  await page.getByText("Stories",{exact:true}).waitFor();
  await save(page,"Second title");
  const data=Buffer.from(await page.evaluate(async()=>[...new Uint8Array(await (await (await (await folder()).getFileHandle("Secret.srs")).getFile()).arrayBuffer())]));
  assert.equal(JSON.parse(strFromU8(unzipSync(data)["show.json"])).collection.title,"Second title");
  await page.evaluate(async()=>{
    const w=await (await (await folder()).getFileHandle("Secret.srs")).createWritable();
    await w.write("external");await w.close();
  });
  await save(page,"Third title");
  assert.equal(await page.evaluate(async()=>await (await (await (await folder()).getFileHandle("Secret.srs")).getFile()).text()),"external");
  await page.locator("a[href='#home']").first().click();
  await click(page,"Save all adventures to folder");
  await page.getByText(/Saved 1 adventure/).waitFor();
  await page.evaluate(()=>{FileSystemHandle.prototype.requestPermission=async()=>"denied"});
  await click(page,"Save all adventures to folder");
  await page.getByText(/Folder access denied/).waitFor();
  await click(page,"Disconnect");
  await page.getByText(/Folder disconnected/).waitFor();
  const fresh=await open(false);
  await fresh.getByText(/Direct folder saving is unavailable/).waitFor();
  await fresh.locator("input[accept='.srs']").setInputFiles({name:"Secret.srs",mimeType:"application/zip",buffer:data});
  await fresh.locator("a[href='#editor']").click();
  assert.equal(await fresh.locator("#scene-title").inputValue(),"Second title");
  assert.deepEqual(bad,[]);
  console.log("Folder saves, reload, external edit protection, library backup, disconnect and fresh profile restore passed");
}finally{await browser.close();server?.httpServer.close()}
