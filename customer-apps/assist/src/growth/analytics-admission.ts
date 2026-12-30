/** Best-effort per-isolate burst shedding, not a global billing limit.
 * No IP address, user agent, fingerprint or rate counter persisted to D1/KV/logs.
 * A salted in-memory hash is cleared each minute; native forwarding never stops.
 */
export function createAnalyticsVisitAdmission(maxKeys=4096,perVisitor=30,perLink=6000,clock=()=>Date.now()){
 let window=-1,salt=0,keys=new Map<string,number>(),links=new Map<string,number>();
 const hash=(s:string)=>{let h=salt;for(let n=0;n<s.length;n++)h=Math.imul(h^s.charCodeAt(n),16777619);return (h>>>0).toString(36)};
 return (request:Request,link:string)=>{
  const minute=Math.floor(clock()/60000);
  if(minute!==window){window=minute;salt=crypto.getRandomValues(new Uint32Array(1))[0];keys.clear();links.clear()}
  const count=links.get(link)||0;
  if(count>=perLink||(!links.has(link)&&links.size>=maxKeys))return false;
  const ip=request.headers.get("CF-Connecting-IP");
  if(ip){
   const key=link+":"+hash(ip.slice(0,64)),seen=keys.get(key)||0;
   if(seen>=perVisitor||(!keys.has(key)&&keys.size>=maxKeys))return false;
   keys.set(key,seen+1);
  }
  links.set(link,count+1);return true;
 };
}
export const admitAnalyticsVisit=createAnalyticsVisitAdmission();
