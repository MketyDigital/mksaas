// Real browser capture of the shipped owner UI, using deterministic synthetic data.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {spawnSync} from "node:child_process";
import vm from "node:vm";
import ts from "typescript";
import {moveRouteTarget} from "../src/route-order.ts";
const compiled=ts.transpileModule(fs.readFileSync(new URL("../src/ui.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const m={exports:{}};
vm.runInNewContext(compiled,{module:m,exports:m.exports,require(id){if(id==="./route-order")return {moveRouteTarget};throw Error("Unexpected require "+id)}});
const sample={usage:{period:"2026-12",used:385420,total:1000000,remaining:614580,state:"active",resetsAt:1798761600,walletEnabled:1,balanceAtoms:250000000,rateMinor:500},range:{from:"2026-12-01",to:"2026-12-30",days:30},totals:{raw_visits:128400,bot_start:42100,general_request:28640,general_join:25480,general_leave:1420,vip_request:5200,vip_join:3860,vip_leave:420,action_received:94700,vip_application:9400,vip_evidence:7200,vip_review:6200,vip_approved:4500,vip_rejected:930,vip_cancelled:90,vip_invite_sent:4420,vip_invite_failed:32,vip_invite_unknown:3,delivery_sent:6210,delivery_failed:140,delivery_unknown:15,delivery_suppressed:260},workspaceEvents:{otherUncaptured:5800},sources:[{id:"fb",label:"Facebook",isDefault:false,captureEnabled:true,attribution:"distinct_invite",visits:72400,generalRequests:16500,generalJoins:14800,trackedUrl:"https://mkety-assist.mkety.app/t/example-facebook"},{id:"tt",label:"TikTok",isDefault:false,captureEnabled:true,attribution:"click_only",visits:56000,trackedUrl:"https://mkety-assist.mkety.app/t/example-tiktok"}],cohorts:{totals:{entered:30000,general_request:28640,general_join:25480,bot_start:25000,vip_application:9400,vip_evidence:7200,vip_approved:4500,vip_request:4100,vip_join:3860},sources:[{source_key:"fb",entered:16500,general_join:14800,vip_application:5200,vip_approved:2600,vip_join:2200}]},nativeUrl:"https://t.me/+example",trackedUrl:"https://mkety-assist.mkety.app/t/example",captureEnabled:true,sourceLimit:5,resourceLimit:5};
const mockScript=`
const demo=${JSON.stringify(sample)};
const calls=[];
window.fetch=async(path,opts)=>{
 const url=new URL(String(path),"https://demo.invalid"),p=url.pathname;
 calls.push(url.pathname+url.search);
 let data={};
 if(p.endsWith("/analytics")){
  data=structuredClone(demo);
  if(url.searchParams.get("range")==="custom"){data.range={from:url.searchParams.get("from"),to:url.searchParams.get("to"),days:8};data.totals.raw_visits=24000;data.workspaceEvents.otherUncaptured=1200;}
  if(url.searchParams.get("range")==="yesterday"){data.range={from:"2026-12-29",to:"2026-12-29",days:1};data.totals.raw_visits=4000;}
 }else if(p==="/api/me")data={features:{growth_analytics_enabled:1},accountStatus:"active"};
 else if(p==="/api/growth-policy")data={policies:[],quota:{used:1,maximum:2}};
 else if(p==="/api/growth/campaigns")data={campaigns:[{id:"demo",name:"Synthetic Indices VIP",status:"active",general_chat_id:"Demo General",vip_chat_id:"Demo VIP",verified_at:1}]};
 else if(p==="/api/usage")data={credits:{balance:250000000},plan:{}};
 return {ok:true,json:async()=>data};
};
`;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const fixture=`
(async()=>{
 try{
  await go("growth");
  state.features.growth_analytics_enabled=1;render();
  const campaign=document.querySelector("[data-growth-analytics]");
  if(!campaign)throw Error("Analytics entry missing");
  await openGrowthAnalytics("demo","month");
  const select=byId("analyticsDays");
  if(select.options.length!==9||select.value!=="month")throw Error("Date options missing");
  select.value="yesterday";select.onchange();await new Promise(r=>setTimeout(r,80));
  if(!calls.some(c=>c.includes("range=yesterday")))throw Error("Yesterday request missing");
  const s=byId("analyticsDays");s.value="custom";s.onchange();
  if(byId("analyticsCustom").hidden)throw Error("Custom fields not visible");
  byId("analyticsFrom").value="2026-12-20";byId("analyticsTo").value="2026-12-27";byId("analyticsApply").click();
  await new Promise(r=>setTimeout(r,80));
  if(!calls.some(c=>c.includes("range=custom&from=2026-12-20&to=2026-12-27")))throw Error("Custom request missing");
  if(!dialog.querySelector('a[download]').href.includes("range=custom"))throw Error("Export filter missing");
  if(!dialog.textContent.includes("24,000")&&!dialog.textContent.includes("24000"))throw Error("Filtered count missing");
  if(!dialog.textContent.includes("385,420"))throw Error("Allowance changed with report range");
  if(!dialog.textContent.includes("Other events (uncaptured)"))throw Error("Uncaptured metric missing");
  if(dialog.innerText.includes("private adjustment reason"))throw Error("Internal fields exposed");
  const before=calls.length;
  byId("analyticsCategory").value="vip";byId("analyticsCategory").onchange();
  if([...dialog.querySelectorAll("[data-event-category]")].some(el=>el.hidden!==(el.dataset.eventCategory!=="vip")))throw Error("VIP category filter failed");
  byId("analyticsSourceFilter").value="fb";byId("analyticsSourceFilter").onchange();
  if([...dialog.querySelectorAll("[data-analytics-source]")].some(el=>el.hidden!==(el.dataset.analyticsSource!=="fb")))throw Error("Source comparison filter failed");
  if(calls.length!==before)throw Error("Local filters made requests");
  const view=new URLSearchParams(location.search).get("view");
  if(view==="month")await openGrowthAnalytics("demo","month");
  else if(view==="custom"){byId("analyticsCategory").value="all";byId("analyticsCategory").onchange();byId("analyticsSourceFilter").value="all";byId("analyticsSourceFilter").onchange();}

  document.body.dataset.analyticsCapture="passed";
 }catch(e){document.body.dataset.analyticsCapture="failed";document.body.dataset.captureError=e.message}
})();
`;
const html=m.exports.renderCustomerPortal({customerName:"Demo workspace",hostname:"demo.assist.mkety.app",email:"owner@example.com",role:"owner"}).replace('<script src="https://checkout.flutterwave.com/v3.js"></script>',"").replace("<script>","<script>"+mockScript).replace(/refresh\(\)\.then\(resumePaymentReturn\)[^\n]*\n<\/script>/,fixture+"\n</script>");
if(!html.includes("analyticsCapture")||html.includes("refresh().then(resumePaymentReturn)"))throw Error("Fixture hook not installed");
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"assist-capture-"));
const file=path.join(tmp,"owner.html");fs.writeFileSync(file,html);
const out=path.resolve(process.env.ANALYTICS_CAPTURE_DIR||"analytics-capture");fs.mkdirSync(out,{recursive:true});
const chrome=process.env.CHROME_BIN||"google-chrome";
const args=["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--no-first-run","--hide-scrollbars","--window-size=1440,1500","--virtual-time-budget=3500","--user-data-dir="+path.join(tmp,"chrome")];
function run(extra,view){
 const r=spawnSync(chrome,[...args,...extra,pathToFileURL(file).href+"?view="+view],{encoding:"utf8",timeout:40000,maxBuffer:8*1024*1024});
 if(r.status!==0)throw Error("Chrome capture failed "+(r.stderr||"").slice(-400));
 return r.stdout;
}
try{
 const dom=run(["--dump-dom"],"custom");
 if(!dom.includes('data-analytics-capture="passed"'))throw Error("Browser analytics filter check failed: "+(dom.match(/data-capture-error="([^"]*)"/)?.[1]||"no completion marker"));
 run(["--screenshot="+path.join(out,"owner-analytics-custom.png")],"custom");
 run(["--screenshot="+path.join(out,"owner-analytics-month.png")],"month");
 run(["--screenshot="+path.join(out,"owner-analytics-vip.png")],"vip");
 console.log("Owner analytics date filters, preserved allowance, CSV query and screenshot capture passed.");
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
