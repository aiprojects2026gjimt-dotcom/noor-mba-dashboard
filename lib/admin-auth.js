import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import {isIP} from "node:net";

const USER = "admin";
const ORIGIN = process.env.DASHBOARD_ORIGIN || "https://noor-mba-dashboard.vercel.app";
const COOKIE = "__Host-gjimt_admin";
const SESSION_MS = 8 * 60 * 60 * 1000;
const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 5;
const attempts = new Map();

export class ApiError extends Error {
  constructor(status,message){super(message);this.status=status;}
}
export const error=(status,message)=>new ApiError(status,message);

// One server-side Vercel secret, never exposed in the browser or repository.
// JSON: {"password":"<your password>","secret":"<32 random bytes in base64>"}
function configuration(){
  try{
    const cfg=JSON.parse(process.env.DASHBOARD_AUTH || "");
    if(typeof cfg.password!=="string"||!cfg.password||cfg.password.length>256 ||
       typeof cfg.secret!=="string"||! /^[A-Za-z0-9+/]{43}=$/.test(cfg.secret))throw new Error();
    const key=Buffer.from(cfg.secret,"base64");
    if(key.length!==32 || key.toString("base64")!==cfg.secret || new Set(key).size<12)throw new Error();
    return {password:cfg.password,key};
  }catch{throw error(503,"Admin login is not configured. Add the DASHBOARD_AUTH secret in Vercel and redeploy.");}
}
function mac(key,domain,value){
  return createHmac("sha256",key).update(domain).update("\0").update(value).digest();
}
function secureMatch(key,domain,a,b){
  return timingSafeEqual(mac(key,domain,a),mac(key,domain,b));
}
function cookie(name,value,maxAge){
  return name+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+Math.max(0,Math.floor(maxAge));
}
export function clearSession(res){
  res.setHeader("Set-Cookie",[
    cookie(COOKIE,"",0),
    cookie("__Host-gjimt_staff","",0),
    cookie("__Host-gjimt_signin_nonce","",0)
  ]);
}
function cookieValue(req){
  const matches=String(req.headers.cookie||"").split(";").map(x=>x.trim()).filter(x=>x.startsWith(COOKIE+"="));
  return matches.length===1?matches[0].slice(COOKIE.length+1):"";
}
function signedToken(cfg,expiresAt){
  const payload=Buffer.from(JSON.stringify({v:1,user:USER,iat:Date.now(),exp:expiresAt,jti:randomBytes(18).toString("base64url")})).toString("base64url");
  // Bind the signature to the password too, so changing either secret or password retires prior sessions.
  const key=mac(cfg.key,"session-key",cfg.password);
  return payload+"."+mac(key,"session",payload).toString("base64url");
}
export function verifyStaff(req){
  const cfg=configuration(), token=cookieValue(req);
  if(typeof token!=="string"||token.length>1024||! /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token))
    throw error(401,"Admin login required.");
  const [payload,signature]=token.split(".");
  const key=mac(cfg.key,"session-key",cfg.password);
  const expected=mac(key,"session",payload).toString("base64url");
  if(!timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))throw error(401,"Admin session invalid. Sign in again.");
  try{
    const p=JSON.parse(Buffer.from(payload,"base64url").toString("utf8"));
    const now=Date.now();
    if(p.v!==1||p.user!==USER||!Number.isSafeInteger(p.iat)||!Number.isSafeInteger(p.exp)||
       p.iat>now+5000||p.exp<=now||p.exp-p.iat>SESSION_MS+1000||p.exp<p.iat)throw new Error();
    return {username:USER,expiresAt:p.exp};
  }catch{throw error(401,"Admin session expired. Sign in again.");}
}
export function signedIn(user){return {authenticated:true,username:user.username,expiresAt:user.expiresAt};}
export function handleError(res,e,{clearOn401=false}={}){
  if(e.status===401&&clearOn401)clearSession(res);
  if(!(e instanceof ApiError)){console.warn("Unexpected dashboard error:",e?.name||"Error");return res.status(500).json({error:"Dashboard server error. Try again."});}
  return res.status(e.status).json({error:e.message});
}
export function protectedRequest(req,res){
  res.setHeader("Cache-Control","private, no-store, max-age=0");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("X-Frame-Options","DENY");
  if(req.method!=="POST"){res.setHeader("Allow","POST");throw error(405,"Method not allowed.");}
  if(process.env.VERCEL_ENV!=="production")throw error(503,"The live dashboard is available only on its production deployment.");
  if(req.headers.origin!==ORIGIN || (req.headers["sec-fetch-site"]&&req.headers["sec-fetch-site"]!=="same-origin"))
    throw error(403,"Request origin not permitted.");
  if(!/^application\/json(?:;|$)/i.test(req.headers["content-type"]||""))throw error(415,"JSON required.");
  if(Number(req.headers["content-length"])>10000)throw error(413,"Request too large.");
  let body;
  try{body=typeof req.body==="string"?JSON.parse(req.body):req.body;}catch{throw error(400,"Invalid request.");}
  if(!body||typeof body!=="object"||Array.isArray(body)||Buffer.byteLength(JSON.stringify(body))>10000)throw error(400,"Invalid request.");
  return body;
}
// Best-effort per-instance protection, in addition to a Vercel Firewall rate-limit rule.
// An in-memory limit does not persist across instances/deployments.
function loginKey(req){
  const raw=String(req.headers["x-vercel-forwarded-for"]||req.headers["x-forwarded-for"]||"").split(",")[0].trim();
  return isIP(raw)?raw:"unknown";
}
function clearOld(now){
  for(const [k,v] of attempts)if(v.until<=now)attempts.delete(k);
}
export function login(req,res,body){
  const cfg=configuration(),now=Date.now(),key=loginKey(req);
  clearOld(now);
  const attempt=attempts.get(key);
  if(attempt&&attempt.count>=MAX_FAILURES){
    res.setHeader("Retry-After",String(Math.max(1,Math.ceil((attempt.until-now)/1000))));
    throw error(429,"Too many unsuccessful attempts. Please try again in a few minutes.");
  }
  const username=typeof body.username==="string"&&body.username.length<=80?body.username:"";
  const password=typeof body.password==="string"&&body.password.length<=256?body.password:"";
  const userOK=secureMatch(cfg.key,"username",username,USER);
  const passOK=secureMatch(cfg.key,"password",password,cfg.password);
  if(!userOK||!passOK){
    if(!attempt&&attempts.size>=10000)throw error(429,"Too many login attempts. Try again later.");
    attempts.set(key,{count:(attempt?.count||0)+1,until:attempt?.until||now+WINDOW_MS});
    throw error(401,"Incorrect username or password.");
  }
  attempts.delete(key);
  const expiresAt=now+SESSION_MS;
  res.setHeader("Set-Cookie",[
    cookie(COOKIE,signedToken(cfg,expiresAt),SESSION_MS/1000),
    cookie("__Host-gjimt_staff","",0),
    cookie("__Host-gjimt_signin_nonce","",0)
  ]);
  return res.status(200).json(signedIn({username:USER,expiresAt}));
}
