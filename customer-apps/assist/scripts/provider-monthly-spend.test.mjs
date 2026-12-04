import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { PROVIDER_MONTHLY_SPEND_SQL } from "../src/billing/provider-monthly-spend.ts";
const month=Date.parse("2026-12-01T00:00:00Z")/1000;
const next=Date.parse("2027-01-01T00:00:00Z")/1000;
test("monthly provider ledger rollup preserves exact budget totals across backfill, mutations, duplicates and rollback",()=>{
 const db=new DatabaseSync(":memory:");
 try{
 db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE customers(id TEXT PRIMARY KEY);
 CREATE TABLE provider_cost_events(id TEXT PRIMARY KEY,customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,cost_micros INTEGER NOT NULL,created_at INTEGER NOT NULL,provider_attempt_id TEXT UNIQUE,usage_event_id TEXT);
 INSERT INTO customers VALUES ('a'),('b');
 `);
 const add=db.prepare("INSERT INTO provider_cost_events VALUES (?,?,?,?,?,NULL)");
 add.run("before","a",99,month-1,"before");
 for(let i=0;i<1000;i++)add.run("event"+i,"a",10,month+i,"attempt"+i);
 add.run("future","a",7,next,"future");
 add.run("other","b",900,month,"other");
 db.exec(readFileSync(new URL("../migrations/0059_provider_monthly_spend.sql",import.meta.url),"utf8"));
 const sum=db.prepare(PROVIDER_MONTHLY_SPEND_SQL),ledger=db.prepare("SELECT COALESCE(SUM(cost_micros),0) AS spent FROM provider_cost_events WHERE customer_id=? AND created_at>=?");
 function parity(){for(const customer of ["a","b","missing"])for(const date of [month,next])assert.equal(sum.get(customer,date).spent,ledger.get(customer,date).spent);}
 parity();assert.equal(sum.get("a",month).spent,10007);
 add.run("new","a",5,month,"new");parity();
 assert.throws(()=>add.run("duplicate","a",1000,month,"new"));parity();
 db.exec("INSERT OR IGNORE INTO provider_cost_events VALUES ('ignored','a',50,"+month+",'new',NULL)");parity();
 db.exec("BEGIN; UPDATE provider_cost_events SET cost_micros=12 WHERE id='new';");parity();db.exec("ROLLBACK");parity();
 db.exec("UPDATE provider_cost_events SET customer_id='b',created_at="+next+",cost_micros=-2 WHERE id='new'");parity();
 db.exec("UPDATE provider_cost_events SET usage_event_id='u' WHERE id='future'");parity();
 db.exec("DELETE FROM provider_cost_events WHERE id='new'");parity();
 db.exec("DELETE FROM customers WHERE id='a'");parity();
 assert.equal(db.prepare("SELECT COUNT(*) n FROM provider_cost_monthly_totals WHERE customer_id='a'").get().n,0);
 const plan=db.prepare("EXPLAIN QUERY PLAN "+PROVIDER_MONTHLY_SPEND_SQL).all("b",month);
 assert.ok(plan.some(r=>r.detail.includes("PRIMARY KEY")&&r.detail.includes("customer_id=? AND month_start>?")));
 assert.ok(plan.every(r=>!r.detail.includes("provider_cost_events")));
 }finally{db.close();}
});
