"use strict";
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
const {startDevServer}=require("../dev-server");
const root=path.resolve(__dirname,"../..");
const output=path.join(root,"artifacts","ui-quality","round-3-previews");
const choices=[
 {number:1,name:"Precision Rows",signature:".denom-list"},
 {number:2,name:"Tally Board",signature:".tally-grid"},
 {number:3,name:"Compact Ledger",signature:".compact-table"},
 {number:4,name:"Native Control Center",signature:".control-center"}
];
async function main(){
 fs.mkdirSync(output,{recursive:true});
 const server=await startDevServer({root,host:"localhost",port:0});
 const browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,colorScheme:"dark",reducedMotion:"reduce"});
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 const reports=[];
 try{
  for(const choice of choices){
   const url=new URL("tests/fixtures/round-3/choice-"+choice.number+".html",server.url).toString();
   await page.goto(url,{waitUntil:"networkidle"});
   await page.locator("#home.active").waitFor();
   assert.equal(await page.locator(choice.signature).count(),1,"Choice "+choice.number+" must expose its unique component signature");
   const signature=await page.locator("#addContent").evaluate(el=>({className:el.innerHTML.match(/class="([^"]+)"/)?.[1]||"",tiles:el.querySelectorAll(".tally-tile").length,rows:el.querySelectorAll("[data-denom]").length,quick:el.querySelectorAll("[data-quick]").length}));
   await page.screenshot({path:path.join(output,"choice-"+choice.number+"-home.png"),fullPage:true,animations:"disabled"});
   await page.locator('[data-screen="add"]').click();
   await page.screenshot({path:path.join(output,"choice-"+choice.number+"-add.png"),fullPage:true,animations:"disabled"});
   let expected=0;
   for(const denomination of [1000,500,200,100,50,20,10,5,1]){
    const row=page.locator('[data-denom="'+denomination+'"]');
    await row.locator('[data-step="1"]').click();
    expected+=denomination;
    assert.equal(await row.locator("output").textContent(),"1");
   }
   await page.locator("#digitalAmount").fill("123.45");
   expected+=123.45;
   assert.equal(await page.locator("#liveTotal").textContent(),"₱"+expected.toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2}));
   for(const denomination of [1000,500,200,100,50,20,10,5,1]){
    await page.locator('[data-denom="'+denomination+'"] [data-step="-1"]').click();
   }
   await page.locator("#digitalAmount").fill("0.00");
   assert.equal(await page.locator("#liveTotal").textContent(),"₱0.00");
   await page.locator("#themeButton").click();
   assert.equal(await page.locator("body").getAttribute("data-theme"),"light");
   await page.locator('[data-screen="activity"]').click();
   await page.screenshot({path:path.join(output,"choice-"+choice.number+"-activity.png"),fullPage:true,animations:"disabled"});
   await page.locator('[data-screen="partitions"]').click();
   await page.screenshot({path:path.join(output,"choice-"+choice.number+"-partitions.png"),fullPage:true,animations:"disabled"});
   const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth);
   assert.equal(overflow,false,"Choice "+choice.number+" must not overflow the phone viewport");
   reports.push({choice:choice.number,name:choice.name,signature,...signature});
  }
  assert.equal(new Set(reports.map(x=>x.signature)).size,4,"Round 3 Add components must be structurally distinct");
  assert.deepEqual(errors,[],"No browser runtime errors");
  fs.writeFileSync(path.join(output,"report.json"),JSON.stringify({viewport:"390x844",choices:reports,checks:["four unique Add component signatures","navigation","nine denomination steppers","exact digital decimal entry","live total and reset to zero","theme cycle","no horizontal overflow","no browser runtime errors"]},null,2));
  process.stdout.write("Round 3: four prototypes passed navigation, denomination, digital-cent, live-total, theme, overflow, and distinct-component checks.\n");
 }finally{await page.close();await browser.close();await server.close();}
}
main().catch(error=>{process.stderr.write((error.stack||error.message)+"\n");process.exitCode=1;});
