// Shared connection metadata only. Never stores student records or credentials.
import {createHash,randomUUID} from "node:crypto";
import {error} from "./admin-auth.js";
export const HEADER=["Event ID","Operation","Connection ID","Chatbot Name","Spreadsheet ID","Format","Worksheet","Updated At"];
const READ="https://www.googleapis.com/auth/spreadsheets.readonly";
const WRITE="https://www.googleapis.com/auth/spreadsheets";
const idValid=id=>typeof id==="string"&&/^[A-Za-z0-9_-]{20,200}$/.test(id);
const keyValid=id=>typeof id==="string"&&/^[A-Za-z0-9_-]{1,100}$/.test(id);
const clean=(v,n)=>typeof v==="string"&&v.length<=n&&!/[\x00-\x1f]/.test(v)?v.trim():null;
const hash=s=>createHash("sha256").update(s).digest("hex");
const fingerprint=b=>JSON.stringify([b.name.toLowerCase(),b.sheetId,b.mode,b.tab]);
export function registryId(){
 const raw=(process.env.DASHBOARD_REGISTRY_ID||"").trim();
 const id=idValid(raw)?raw:raw.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,200})(?:\/|$)/)?.[1];
 if(!id)throw error(503,"Shared registry not configured. Set DASHBOARD_REGISTRY_ID in Vercel and redeploy.");
 return id;
}
function validate(b,id){
 if(!b||!keyValid(b.id)||!idValid(b.sheetId)||b.sheetId===id||!clean(b.name,80)||!["auto","campaign","generic"].includes(b.mode)||clean(b.tab,100)===null||(b.mode==="campaign"&&b.tab.trim()))throw error(400,"Invalid chatbot connection. Use a different Google Sheet from the registry.");
 return {id:b.id,name:b.name.trim(),sheetId:b.sheetId,mode:b.mode,tab:b.tab.trim()};
}
function replay(values,id){
 if(!Array.isArray(values)||!HEADER.every((h,i)=>values[0]?.[i]===h))throw error(503,"Registry needs the exact header row in the Registry worksheet. See README.");
 if(values.length>10001)throw error(503,"Registry log is full. Ask the dashboard administrator to archive it safely.");
 const bots=new Map(),eventIds=new Set(),oldIds=new Set(),oldFingerprints=new Set();
 for(const r of values.slice(1)){
  if(!r?.some(x=>String(x).trim()))continue;
  const [event,op,key,name,sheetId,mode,tab=""]=r;
  if(!keyValid(event)||!keyValid(key)||!["UPSERT","DELETE","IMPORT"].includes(op))throw error(503,"Invalid registry event. Restore the registry from its version history.");
  if(eventIds.has(event))continue;
  eventIds.add(event);
  if(op==="DELETE"){bots.delete(key);oldIds.add(key);continue;}
  let bot;try{bot=validate({id:key,name,sheetId,mode,tab},id);}catch{throw error(503,"Invalid registry connection. Restore the registry from its version history.");}
  const fp=fingerprint(bot);
  if(op==="IMPORT"&&(oldIds.has(key)||oldFingerprints.has(fp)||[...bots.values()].some(x=>x.name.toLowerCase()===bot.name.toLowerCase())))continue;
  bots.set(key,bot);oldIds.add(key);oldFingerprints.add(fp);
 }
 return {bots,eventIds,oldIds,oldFingerprints};
}
const row=(op,b,event=randomUUID())=>[event,op,b.id,b.name||"",b.sheetId||"",b.mode||"",b.tab||"",new Date().toISOString()];
export async function registryAction(body,{jsonFetch,serviceCredential}){
 const id=registryId(),base="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(id)+"/values/"+encodeURIComponent("'Registry'!A:H");
 const fetchRegistry=async()=>replay((await jsonFetch(base+"?valueRenderOption=UNFORMATTED_VALUE",{method:"GET",headers:{Authorization:"Bearer "+await serviceCredential(READ)}},"registry")).values,id);
 const state=await fetchRegistry();
 const {bots,oldIds,oldFingerprints}=state;
 let rows=[];
 switch(body.action){
 case "registry.list":break;
 case "registry.import": {
  if(!Array.isArray(body.bots)||body.bots.length>15)throw error(400,"Invalid connection migration batch.");
  for(const raw of body.bots){
   const bot=validate(raw,id),fp=fingerprint(bot);
   if(oldIds.has(bot.id)||oldFingerprints.has(fp)||[...bots.values()].some(x=>x.name.toLowerCase()===bot.name.toLowerCase()))continue;
   // Stable import event prevents duplicate imports on retries; old IDs and fingerprints
   // remain tombstoned so an old browser cannot restore deleted connections.
   rows.push(row("IMPORT",bot,hash("import:"+fp)));
   bots.set(bot.id,bot);oldIds.add(bot.id);oldFingerprints.add(fp);
  }
  break;
 }
 case "registry.save":{
  const bot=validate(body.bot,id);
  if(body.intent==="edit"&&!bots.has(bot.id))throw error(409,"This connection no longer exists. Refresh the registry.");
  if(body.intent==="add"&&oldIds.has(bot.id))throw error(409,"This connection ID is already used. Refresh the registry.");
  if(!["add","edit"].includes(body.intent))throw error(400,"Invalid save operation.");
  if([...bots.values()].some(x=>x.id!==bot.id&&x.name.toLowerCase()===bot.name.toLowerCase()))throw error(409,"A chatbot with this name already exists.");
  rows.push(row("UPSERT",bot));bots.set(bot.id,bot);break;
 }
 case "registry.remove":
  if(!keyValid(body.id))throw error(400,"Invalid connection ID.");
  if(bots.has(body.id))rows.push(row("DELETE",{id:body.id}));bots.delete(body.id);break;
 default:throw error(400,"Unsupported registry action.");
 }
 if(rows.length){
  if(bots.size>500||state.eventIds.size+rows.length>10000)throw error(409,"Registry capacity reached.");
  await jsonFetch(base+":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",{method:"POST",headers:{Authorization:"Bearer "+await serviceCredential(WRITE),"Content-Type":"application/json"},body:JSON.stringify({majorDimension:"ROWS",values:rows})},"registry");
  return {bots:[...(await fetchRegistry()).bots.values()]};
 }
 return {bots:[...bots.values()]};
}
