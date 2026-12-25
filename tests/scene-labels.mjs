import {chromium} from "playwright";
import {preview} from "vite";
import assert from "node:assert/strict";
const server=process.argv[2]?null:await preview({base:"/developer/",preview:{host:"127.0.0.1",port:4224,strictPort:true}});
const url=process.argv[2]||"http://127.0.0.1:4224/developer/";
const browser=await chromium.launch({channel:"chrome"});
try{
 for(const lang of ["en","he","es","de"]){
   const page=await browser.newPage();
   page.setDefaultTimeout(10000);
   async function verify(){
     const text=await page.locator("main").evaluate(el=>[el.textContent,...Array.from(el.querySelectorAll("[aria-label],[title]"),e=>e.getAttribute("aria-label")||e.title)].join("\n"));
     assert.doesNotMatch(text,/adventure|abenteuer|aventura|\u05d4\u05e8\u05e4\u05ea\u05e7/i);
   }
   await page.goto(url+"?lang="+lang);
   await page.locator(".developer-library").waitFor();
   await verify();
   if(lang==="en"){
     assert.equal(await page.locator(".developer-library h1").textContent(),"Scene library");
     assert.match(await page.locator(".developer-library h2").textContent(),/^Available scenes/);
     await page.getByRole("button",{name:"New scene",exact:true}).waitFor();
   }
   await page.locator(".developer-library > button").first().click();
   await page.locator("#scene-title").waitFor();
   await verify();
   if(lang==="en"){
     for(const name of ["Save scene","Export scene file","Open scene file"])
       await page.getByRole("button",{name,exact:true}).waitFor();
   }
   await page.locator("header .brand").click();
   await page.locator(".scene-options").click();
   await page.locator(".scene-removal").waitFor();
   await verify();
   await page.locator(".scene-removal .danger").click();
   await verify();
   await page.locator(".scene-removal button").first().click();
   await page.locator(".library-scene").first().click();
   await page.locator(".stage").first().waitFor();
   await verify();
   console.log(lang,"library, editor, removal and player labels passed");
   await page.close();
 }
} finally {await browser.close();server?.httpServer.close()}
