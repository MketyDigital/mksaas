import test from "node:test";
import assert from "node:assert/strict";
import {followUpReviewText,isPrivateReviewGroup,vipReviewDetails,sendVipEvidencePhoto,loadVipReviewEvidence} from "../src/review-notifications.ts";
test("default group card never reveals draft; opted-in card includes prepared text",()=>{
 const input={assistantName:"Test",conversationId:"conv",reasonLabel:"Owner review",deliveryStatus:"Draft only",draft:"Confidential customer draft",unknown:false};
 assert.ok(!followUpReviewText(input,false).includes(input.draft));assert.ok(followUpReviewText(input,true).includes(input.draft));
 assert.ok(!followUpReviewText({...input,unknown:true},true).includes(input.draft));
 assert.equal(isPrivateReviewGroup({ok:true,result:{id:-123,type:"supergroup"}},"-123"),true);
 assert.equal(isPrivateReviewGroup({ok:true,result:{id:-123,type:"supergroup",username:"public"}},"-123"),false);
 assert.equal(isPrivateReviewGroup({ok:true,result:{id:-999,type:"group"}},"-123"),false);
});
test("VIP photo uses protected upload only with bounded JPEG and correct destination",async()=>{
 const e={applicationId:"app",method:"Broker",firstName:"User",telegramId:"123",reference:"REF123",photoKey:"growth-evidence/c/a/app.jpg"};
 let calls=0;const media={get:async()=>({size:3,arrayBuffer:async()=>new Uint8Array([255,216,255]).buffer})};
 const fetcher=async(_url,opt)=>{calls++;assert.equal(opt.body.get("chat_id"),"-123");assert.equal(opt.body.get("protect_content"),"true");assert.equal(opt.body.get("message_thread_id"),"7");return Response.json({ok:true})};
 assert.equal(await sendVipEvidencePhoto(media,"token","-123",e,"7",fetcher),true);
 assert.equal(await sendVipEvidencePhoto(media,"token","-123",{...e,photoKey:null},"7",fetcher),false);
 assert.equal(await sendVipEvidencePhoto({get:async()=>({size:6*1024*1024})},"token","-123",e,"7",fetcher),false);
 assert.equal(calls,1);assert.ok(vipReviewDetails(e,true).includes("REF123"));assert.ok(vipReviewDetails(e,false).includes("unavailable here"));
});
test("VIP lookup binds tenant assistant approval and rejects unexpected R2 path",async()=>{
 const db={prepare(sql){assert.ok(sql.includes("app.customer_id=? AND app.assistant_id=? AND app.approval_id=?"));assert.ok(sql.includes("evidence_purge_requested_at IS NULL"));return {bind(...args){assert.deepEqual(args,["c","a","approval",10]);return {first:async()=>({id:"app",evidence_r2_key:"growth-evidence/other/a/app.jpg",evidence_text:"ref"})}}}}};
 const e=await loadVipReviewEvidence(db,{customerId:"c",assistantId:"a",approvalId:"approval"},10);
 assert.equal(e.photoKey,null);assert.equal(e.reference,"ref");
});
