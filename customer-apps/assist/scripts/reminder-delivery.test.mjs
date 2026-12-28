import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { REMINDER_CLAIM_SQL, REMINDER_RECOVER_SQL, REMINDER_DELIVERED_SQL, REMINDER_UNKNOWN_SQL, REMINDER_REJECTED_SQL, REMINDER_PREFLIGHT_FAILED_SQL, isDefiniteReminderRejection } from '../src/queues/reminder-delivery.ts';

function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE reminders(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,conversation_id TEXT,due_at INTEGER NOT NULL,status TEXT,attempts INTEGER,last_error TEXT,delivered_at INTEGER);
  CREATE TABLE conversations(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,external_conversation_id TEXT,business_connection_id TEXT,reminders_opt_out INTEGER);
  CREATE TABLE reminder_policies(assistant_id TEXT,customer_id TEXT,enabled INTEGER);
  INSERT INTO conversations VALUES ('conv','tenant','assistant','chat',NULL,0);
  INSERT INTO reminders VALUES ('rem','tenant','assistant','conv',100,'scheduled',0,NULL,NULL);`);
  db.exec(readFileSync(new URL('../migrations/0090_reminder_delivery_claim.sql',import.meta.url),'utf8'));
  const claim=(...args)=>db.prepare(REMINDER_CLAIM_SQL).get(...(args.length?args:[120,'rem','tenant','assistant',100,0,120,'chat',null]));
  const row=()=>db.prepare('SELECT * FROM reminders').get();
  return {db,claim,row};
}
test('conditional claim admits exactly one sender and successful send cannot be replayed',()=>{
 const {db,claim,row}=fixture();
 try {
  assert.equal(claim().id,'rem');assert.equal(claim(),undefined);
  assert.equal(row().status,'sending');
  assert.equal(db.prepare(REMINDER_DELIVERED_SQL).run(121,'rem','tenant','assistant',120).changes,1);
  assert.equal(claim(),undefined);assert.equal(row().status,'delivered');
 }finally{db.close();}
});
test('claim rejects stale attempt, due date, foreign identity, changed destination, opt-out and disabled policy',()=>{
 const {db,claim,row}=fixture();
 try{
  assert.equal(claim(120,'rem','other','assistant',100,0,120,'chat',null),undefined);
  assert.equal(claim(120,'rem','tenant','assistant',100,1,120,'chat',null),undefined);
  assert.equal(claim(120,'rem','tenant','assistant',99,0,120,'chat',null),undefined);
  assert.equal(claim(120,'rem','tenant','assistant',100,0,120,'other',null),undefined);
  db.exec("UPDATE conversations SET reminders_opt_out=1");assert.equal(claim(),undefined);
  db.exec("UPDATE conversations SET reminders_opt_out=0; INSERT INTO reminder_policies VALUES ('assistant','tenant',0)");assert.equal(claim(),undefined);
  assert.equal(row().status,'scheduled');
 }finally{db.close();}
});
test('ambiguous send and expired claims are terminal and never automatically replayed',()=>{
 const {db,claim,row}=fixture();
 try{
  claim();assert.equal(db.prepare(REMINDER_RECOVER_SQL).run(119).changes,0);
  assert.equal(db.prepare(REMINDER_RECOVER_SQL).run(120).changes,1);
  assert.equal(row().status,'failed');assert.equal(row().last_error,'delivery_outcome_unknown');
  assert.equal(row().due_at,100);assert.equal(claim(),undefined);
  assert.equal(db.prepare(REMINDER_DELIVERED_SQL).run(121,'rem','tenant','assistant',120).changes,0);
 }finally{db.close();}
});
test('definite rejection may retry; stale preflight cannot overwrite an active send',()=>{
 const {db,claim,row}=fixture();
 try{
  claim();
  assert.equal(db.prepare(REMINDER_PREFLIGHT_FAILED_SQL).run(1,'error','scheduled',200,'rem','tenant','assistant',100,0).changes,0);
  assert.equal(db.prepare(REMINDER_REJECTED_SQL).run(1,'telegram_rejected','scheduled',200,'rem','tenant','assistant',120).changes,1);
  assert.equal(claim(),undefined);
  assert.equal(claim(201,'rem','tenant','assistant',200,1,201,'chat',null).id,'rem');
  assert.equal(db.prepare(REMINDER_UNKNOWN_SQL).run('rem','tenant','assistant',120).changes,0);
  assert.equal(db.prepare(REMINDER_UNKNOWN_SQL).run('rem','tenant','assistant',201).changes,1);
  assert.equal(row().status,'failed');
 }finally{db.close();}
});
test('only a single-chunk explicit Telegram 4xx rejection is eligible for existing retry policy',()=>{
 assert.equal(isDefiniteReminderRejection({ok:false,error_code:429},1),true);
 assert.equal(isDefiniteReminderRejection({ok:false,error_code:403},1),true);
 for(const x of [null,{ok:false},{ok:false,error_code:500},{ok:false,error_code:408},{ok:true,error_code:400}])assert.equal(isDefiniteReminderRejection(x,1),false);
 assert.equal(isDefiniteReminderRejection({ok:false,error_code:429},2),false);
});
