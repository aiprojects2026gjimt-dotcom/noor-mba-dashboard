// Production-only API. No Google credentials or student records in the browser storage.
import { getVercelOidcToken } from "@vercel/oidc";
import { protectedRequest,verifyStaff,signedIn,clearSession,error,handleError } from "../lib/admin-auth.js";

import {registryAction,registryId} from "../lib/registry.js";

const SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const STANDARD_RANGES = ["'Campaign_Recipients'!A:V","'Chatbot_Sessions'!A:L","'WhatsApp_Events'!A:L"];
const MAX_RESPONSE = 3_800_000;
const credentialCache=new Map(), pendingCredential=new Map();

async function jsonFetch(url,opts,stage) {
  let response;
  try {
    response=await fetch(url,{...opts,redirect:"error",signal:AbortSignal.timeout(12000)});
  }catch{console.warn("Dashboard upstream unavailable:",stage);throw error(502,"Google connection unavailable. Try again.");}
  if(!response.ok){
    console.warn("Dashboard upstream error:",stage,response.status);
    if(stage==="registry"&&[400,403,404].includes(response.status))throw error(503,"Shared registry unavailable. Check Registry worksheet, spreadsheet ID and Editor sharing.");
    if(stage==="registry"&&response.status===429)throw error(429,"Google Sheets rate limit reached. Refresh shortly.");
    if(stage==="sheets"&&[403,404,429].includes(response.status)){
      throw error(response.status,response.status===403?"The service account cannot read this spreadsheet. Share it as Viewer.":response.status===404?"Spreadsheet not accessible. Check its ID and Viewer sharing.":"Google Sheets rate limit reached. Try again shortly.");
    }
    throw error(502,stage==="federation"?"Vercel identity exchange failed. Check OIDC provider settings.":stage==="impersonation"?"Service account access failed. Check Workload Identity User permission and IAM Credentials API.":"Google Sheets request failed.");
  }
  const body=await response.text();
  if(Buffer.byteLength(body)>MAX_RESPONSE)throw error(413,"This worksheet is too large for a single dashboard request. Use a smaller reporting worksheet.");
  try{return JSON.parse(body);}catch{throw error(502,"Google returned an invalid response.");}
}
async function acquireCredential(scope){
  const number=process.env.GCP_PROJECT_NUMBER, pool=process.env.GCP_WORKLOAD_IDENTITY_POOL_ID,
       provider=process.env.GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID, account=process.env.GCP_SERVICE_ACCOUNT_EMAIL;
  if(!process.env.GCP_PROJECT_ID || !/^\d+$/.test(number||"") || !/^[a-z0-9-]+$/.test(pool||"") ||
     !/^[a-z0-9-]+$/.test(provider||"") || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(account||""))
    throw error(503,"Google Cloud environment variables are missing or invalid. Check Vercel project settings.");
  let oidc;
  try{oidc=await getVercelOidcToken();}catch{throw error(503,"Vercel OIDC token unavailable. Verify Team issuer mode and production deployment.");}
  if(!oidc)throw error(503,"Vercel OIDC token unavailable.");
  const federated=await jsonFetch("https://sts.googleapis.com/v1/token",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
      grantType:"urn:ietf:params:oauth:grant-type:token-exchange",
      audience:"//iam.googleapis.com/projects/"+number+"/locations/global/workloadIdentityPools/"+pool+"/providers/"+provider,
      requestedTokenType:"urn:ietf:params:oauth:token-type:access_token",
      scope:"https://www.googleapis.com/auth/cloud-platform",
      subjectTokenType:"urn:ietf:params:oauth:token-type:jwt",subjectToken:oidc
    })
  },"federation");
  if(typeof federated.access_token!=="string")throw error(502,"Google identity exchange did not return a credential.");
  const generated=await jsonFetch("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/"+encodeURIComponent(account)+":generateAccessToken",{
    method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+federated.access_token},
    body:JSON.stringify({scope:[scope],lifetime:"3600s"})
  },"impersonation");
  const expires=Date.parse(generated.expireTime);
  if(typeof generated.accessToken!=="string" || !Number.isFinite(expires) || expires<Date.now()+1000)
    throw error(502,"Google did not return a valid Google credential.");
  credentialCache.set(scope,{token:generated.accessToken,expires});
  return generated.accessToken;
}
async function serviceCredential(scope=SCOPE){
  const cached=credentialCache.get(scope);
  if(cached&&cached.expires>Date.now()+60_000)return cached.token;
  if(!pendingCredential.has(scope))pendingCredential.set(scope,acquireCredential(scope).finally(()=>pendingCredential.delete(scope)));
  return pendingCredential.get(scope);
}
function sheetPath(body){
  if(typeof body.sheetId!=="string" || !/^[A-Za-z0-9_-]{20,200}$/.test(body.sheetId))
    throw error(400,"Invalid Google spreadsheet ID.");
  let path="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(body.sheetId);
  if(body.action==="meta")return path+"?"+new URLSearchParams({fields:"properties(title,timeZone),sheets(properties(title,hidden,sheetType))"});
  if(body.action!=="values")throw error(400,"Unsupported dashboard action.");
  const query=new URLSearchParams({majorDimension:"ROWS"});
  if(body.format==="campaign"){
    query.set("valueRenderOption","UNFORMATTED_VALUE");query.set("dateTimeRenderOption","SERIAL_NUMBER");
    STANDARD_RANGES.forEach(range=>query.append("ranges",range));
  }else if(body.format==="generic"){
    if(typeof body.tab!=="string"||!body.tab.trim()||body.tab.length>100||/[\x00-\x1f]/.test(body.tab))
      throw error(400,"Invalid worksheet name.");
    query.set("valueRenderOption","FORMATTED_VALUE");
    query.append("ranges","'"+body.tab.replace(/'/g,"''")+"'");
  }else throw error(400,"Unknown dashboard format.");
  return path+"/values:batchGet?"+query;
}
async function serve(req,res){
  const body=protectedRequest(req,res);
  if(body.action==="session"){
    try{return res.status(200).json(signedIn(verifyStaff(req)));}
    catch(e){
      if(e.status!==401)throw e;
      clearSession(res);
      return res.status(200).json({authenticated:false});
    }
  }
  if(body.action==="logout"){
    clearSession(res);
    return res.status(200).json({authenticated:false});
  }
  // No password authentication route here: all sign-ins use /api/login.
  // Authorization precedes all spreadsheet operations, including metadata.
  verifyStaff(req);
  if(typeof body.action==="string"&&body.action.startsWith("registry."))return res.status(200).json(await registryAction(body,{jsonFetch,serviceCredential}));
  const path=sheetPath(body);
  if(process.env.DASHBOARD_REGISTRY_ID&&body.sheetId===registryId())throw error(400,"The shared registry is not a student data sheet.");
  const token=await serviceCredential();
  const data=await jsonFetch(path,{method:"GET",headers:{Authorization:"Bearer "+token}},"sheets");
  return res.status(200).json(data);
}
export default async function handler(req,res){
  try{await serve(req,res);}
  catch(e){return handleError(res,e,{clearOn401:true});}
}
