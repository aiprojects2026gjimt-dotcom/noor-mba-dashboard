// Production-only API. No Google credentials or student records in the browser storage.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { getVercelOidcToken } from "@vercel/oidc";

// Public OAuth client ID from the existing Google Cloud client.
// Verify it against the full copied Client ID in Google Cloud before deployment.
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "20717963794-j49h74shmgvrm0oh8fbm33sijjoceo5k.apps.googleusercontent.com";
const ORIGIN = process.env.DASHBOARD_ORIGIN || "https://noor-mba-dashboard.vercel.app";
const STAFF = new Set((process.env.DASHBOARD_ALLOWED_EMAILS || "aiprojects2026gjimt@gmail.com").split(",").map(s=>s.trim().toLowerCase()).filter(Boolean));
const SESSION = "__Host-gjimt_staff";
const NONCE = "__Host-gjimt_signin_nonce";
const verifier = new OAuth2Client(CLIENT_ID);
const SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const STANDARD_RANGES = ["'Campaign_Recipients'!A:V","'Chatbot_Sessions'!A:L","'WhatsApp_Events'!A:L"];
const MAX_RESPONSE = 3_800_000;
let credentialCache = null, pendingCredential = null;

class ApiError extends Error {
  constructor(status,message){super(message);this.status=status;}
}
const error=(status,message)=>new ApiError(status,message);
function cookies(req) {
  const result = Object.create(null);
  for (const pair of String(req.headers.cookie || "").split(";")) {
    const i=pair.indexOf("=");
    if(i>0)result[pair.slice(0,i).trim()]=pair.slice(i+1).trim();
  }
  return result;
}
function cookie(name,value,maxAge){
  return name+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+Math.max(0,Math.floor(maxAge));
}
function setCookies(res,...items){res.setHeader("Set-Cookie",items);}
function same(a,b){
  return typeof a==="string"&&typeof b==="string"&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
}
async function verifyStaff(jwt) {
  if(typeof jwt!=="string"||jwt.length>3700||! /^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt))throw error(401,"Staff sign-in required.");
  let payload;
  try { payload=(await verifier.verifyIdToken({idToken:jwt,audience:CLIENT_ID})).getPayload(); }
  catch {throw error(401,"Staff sign-in expired or invalid. Sign in again.");}
  if(!payload || !["accounts.google.com","https://accounts.google.com"].includes(payload.iss) ||
      payload.aud!==CLIENT_ID || !Number.isFinite(payload.exp) || payload.exp<=Math.floor(Date.now()/1000))
    throw error(401,"Staff sign-in expired or invalid. Sign in again.");
  // The approved Gmail account is an authoritative Google identity.
  // For non-Gmail addresses require a hosted Google Workspace identity as well.
  const email=String(payload.email||"").toLowerCase();
  const authoritative=email.endsWith("@gmail.com") || (payload.hd && email.endsWith("@"+String(payload.hd).toLowerCase()));
  if(payload.email_verified!==true || !authoritative || !STAFF.has(email))
    throw error(403,"This Google account is not authorized for the GJIMT dashboard.");
  return {email,expiresAt:payload.exp*1000,nonce:payload.nonce};
}
function signedIn(user){return {authenticated:true,email:user.email,expiresAt:user.expiresAt};}
function newChallenge(res){
  const nonce=randomBytes(32).toString("base64url");
  setCookies(res,cookie(SESSION,"",0),cookie(NONCE,nonce,3600));
  return {authenticated:false,clientId:CLIENT_ID,nonce};
}
async function jsonFetch(url,opts,stage) {
  let response;
  try {
    response=await fetch(url,{...opts,redirect:"error",signal:AbortSignal.timeout(12000)});
  }catch{console.warn("Dashboard upstream unavailable:",stage);throw error(502,"Google connection unavailable. Try again.");}
  if(!response.ok){
    console.warn("Dashboard upstream error:",stage,response.status);
    if(stage==="sheets"&&[403,404,429].includes(response.status)){
      throw error(response.status,response.status===403?"The service account cannot read this spreadsheet. Share it as Viewer.":response.status===404?"Spreadsheet not accessible. Check its ID and Viewer sharing.":"Google Sheets rate limit reached. Try again shortly.");
    }
    throw error(502,stage==="federation"?"Vercel identity exchange failed. Check OIDC provider settings.":stage==="impersonation"?"Service account access failed. Check Workload Identity User permission and IAM Credentials API.":"Google Sheets request failed.");
  }
  const body=await response.text();
  if(Buffer.byteLength(body)>MAX_RESPONSE)throw error(413,"This worksheet is too large for a single dashboard request. Use a smaller reporting worksheet.");
  try{return JSON.parse(body);}catch{throw error(502,"Google returned an invalid response.");}
}
async function acquireCredential(){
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
    body:JSON.stringify({scope:[SCOPE],lifetime:"3600s"})
  },"impersonation");
  const expires=Date.parse(generated.expireTime);
  if(typeof generated.accessToken!=="string" || !Number.isFinite(expires) || expires<Date.now()+1000)
    throw error(502,"Google did not return a valid read-only credential.");
  credentialCache={token:generated.accessToken,expires};
  return credentialCache.token;
}
async function serviceCredential(){
  if(credentialCache && credentialCache.expires>Date.now()+60_000)return credentialCache.token;
  if(!pendingCredential)pendingCredential=acquireCredential().finally(()=>{pendingCredential=null;});
  return pendingCredential;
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
  res.setHeader("Cache-Control","private, no-store, max-age=0");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("X-Frame-Options","DENY");
  if(req.method!=="POST"){res.setHeader("Allow","POST");throw error(405,"Method not allowed.");}
  if(process.env.VERCEL_ENV!=="production")throw error(503,"The live dashboard is available only on its production deployment.");
  if(req.headers.origin!==ORIGIN || (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"]!=="same-origin"))
    throw error(403,"Request origin not permitted.");
  if(!/^application\/json(?:;|$)/i.test(req.headers["content-type"]||""))throw error(415,"JSON required.");
  if(Number(req.headers["content-length"])>10000)throw error(413,"Request too large.");
  let body;
  try {body=typeof req.body==="string"?JSON.parse(req.body):req.body;} catch{throw error(400,"Invalid request.");}
  if(!body||typeof body!=="object"||Array.isArray(body)||Buffer.byteLength(JSON.stringify(body))>10000)throw error(400,"Invalid request.");
  const jar=cookies(req);
  if(body.action==="session"){
    try{return res.status(200).json(signedIn(await verifyStaff(jar[SESSION])));}
    catch(e){if(![401,403].includes(e.status))throw e;return res.status(200).json(newChallenge(res));}
  }
  if(body.action==="logout"){
    setCookies(res,cookie(SESSION,"",0),cookie(NONCE,"",0));
    return res.status(200).json({authenticated:false});
  }
  if(body.action==="login"){
    const user=await verifyStaff(body.credential);
    if(!jar[NONCE] || !same(user.nonce,jar[NONCE]))throw error(401,"Sign-in challenge expired. Reload and try again.");
    setCookies(res,cookie(SESSION,body.credential,(user.expiresAt-Date.now())/1000),cookie(NONCE,"",0));
    return res.status(200).json(signedIn(user));
  }
  // Authorization precedes every sheet operation, including metadata.
  await verifyStaff(jar[SESSION]);
  const path=sheetPath(body);
  const token=await serviceCredential();
  const data=await jsonFetch(path,{method:"GET",headers:{Authorization:"Bearer "+token}},"sheets");
  return res.status(200).json(data);
}
export default async function handler(req,res){
  try{await serve(req,res);}
  catch(e){
    if(e.status===401)setCookies(res,cookie(SESSION,"",0),cookie(NONCE,"",0));
    if(!(e instanceof ApiError)){console.warn("Unexpected dashboard error:",e?.name||"Error");return res.status(500).json({error:"Dashboard server error. Try again."});}
    return res.status(e.status).json({error:e.message});
  }
}
