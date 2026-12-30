/** UTC calendar-day filters shared by summary, resource reports and CSV. */
const DAY=86400;
const dateDay=(s:string|null):number|null=>{
 if(!s||!/^\d{4}-\d{2}-\d{2}$/.test(s))return null;
 const n=Date.parse(s+"T00:00:00Z");
 return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===s?Math.floor(n/86400000):null;
};
export function analyticsDateRange(url:URL,at=Math.floor(Date.now()/1000)){
 const today=Math.floor(at/DAY),date=new Date(today*86400000);
 const month=Math.floor(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1)/86400000);
 const previous=Math.floor(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()-1,1)/86400000);
 const preset=url.searchParams.get("range")??"rolling";
 let firstDay=today,lastDay=today;
 if(preset==="custom"){
  const a=dateDay(url.searchParams.get("from")),b=dateDay(url.searchParams.get("to"));
  if(a===null||b===null)return null;firstDay=a;lastDay=b;
 }else if(preset==="today"){}else if(preset==="yesterday"){firstDay=lastDay=today-1}
 else if(preset==="month"){firstDay=month}
 else if(preset==="previous_month"){firstDay=previous;lastDay=month-1}
 else if(preset==="rolling"){
  const raw=url.searchParams.get("days")??"30";
  if(!["1","7","30","90","365"].includes(raw))return null;
  firstDay=today-Number(raw)+1;
 }else return null;
 if(firstDay>lastDay||lastDay>today||firstDay<today-365||lastDay-firstDay+1>365)return null;
 return {days:lastDay-firstDay+1,firstDay,lastDay,timezone:"UTC",preset,from:new Date(firstDay*86400000).toISOString().slice(0,10),to:new Date(lastDay*86400000).toISOString().slice(0,10)};
}
