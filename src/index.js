// Xiaohongshu (小红书/RedNote) MCP Server for Cloudflare Workers
// Streamable HTTP (stateless JSON-RPC), read-only.
//   POST https://<your-worker>.workers.dev/mcp
//   Header: Authorization: Bearer <MCP_API_KEY> (or x-api-key)
//
// Reality check (important):
// - Xiaohongshu has NO public official API for personal search/feed.
// - This server only reads PUBLIC web pages (explore / search_result /
//   note explore page) with no login, no cookie, no account.
// - Public pages frequently hit login wall / captcha / anti-bot,
//   especially from Cloudflare egress IPs. Best-effort only.
// - Home feed is NOT the user's personalised/following feed.
// - Note links returned are share/explore links (never search_result).
//   Detail pages often need xsec_token; without it may not open.
//
// Secrets: MCP_API_KEY (required in production)
// Vars: XHS_PUBLIC_FALLBACK "1" default / "0" disables public fetching

const SUPPORTED_PROTOCOLS = ["2025-11-25","2025-06-18","2025-03-26","2024-11-05"];
const cache = new Map();

const TOOLS = [
  { name:"xhs_status", description:"检查小红书 MCP 当前能用什么。角色第一次用小红书前先调这个，不要猜。", inputSchema:{type:"object",properties:{},additionalProperties:false} },
  { name:"xhs_search_notes", description:"在小红书按关键词搜索公开笔记（公开网页兜底，非官方，可能被登录墙/验证码挡住）。返回标题、作者、点赞、分享链接。想知道某个话题/明星/好物在小红书大家在说什么时用。", inputSchema:{type:"object",properties:{query:{type:"string",description:"搜索关键词，例如 TWS 韩志薰"},limit:{type:"integer",minimum:1,maximum:25,description:"返回条数，默认10"}},required:["query"],additionalProperties:false} },
  { name:"xhs_home_feed", description:"刷小红书首页/发现页公开流（公开网页兜底，非本人账号个性化推荐/关注流，可能被登录墙挡住）。随便看看小红书现在有什么时用，并如实说明来源。", inputSchema:{type:"object",properties:{limit:{type:"integer",minimum:1,maximum:25,description:"返回条数，默认10"}},additionalProperties:false} },
  { name:"xhs_note_detail", description:"打开一篇小红书笔记的分享链接，读标题/正文/作者（公开网页兜底）。把用户给的 explore 分享链接原样传进来，不要传 search_result 链接。", inputSchema:{type:"object",properties:{url:{type:"string",description:"小红书分享链接 https://www.xiaohongshu.com/explore/..."}},required:["url"],additionalProperties:false} },
];

function corsHeaders(){return{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Allow-Headers":"*","Access-Control-Expose-Headers":"Mcp-Session-Id, MCP-Protocol-Version","Access-Control-Max-Age":"86400"};}
function json(body,status=200,extra={}){return new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json; charset=utf-8",...corsHeaders(),...extra}});}
function textResult(text,isError=false){return{content:[{type:"text",text}],isError};}
function clampLimit(v,d=10){const n=parseInt(v,10);return Number.isFinite(n)?Math.min(25,Math.max(1,n)):d;}
function fallbackOn(env){return String(env.XHS_PUBLIC_FALLBACK??"1")!=="0";}
async function cached(key,ttl,fn){const h=cache.get(key);if(h&&Date.now()-h.at<ttl)return h.value;const v=await fn();cache.set(key,{at:Date.now(),value:v});if(cache.size>200)cache.delete(cache.keys().next().value);return v;}

function unescapeStr(s){try{return JSON.parse(`"${s.replace(/"/g,'\\"')}"`);}catch{return s.replace(/\\u([0-9a-fA-F]{4})/g,(_,h)=>String.fromCharCode(parseInt(h,16))).replace(/\\n/g,"\n").replace(/\\"/g,'"').replace(/\\\\/g,"\\");}}

// Defensive parser: XHS pages embed __INITIAL_STATE__ JSON with note cards.
// Schema unstable; extract id/title/desc/nickname/likedCount triples.
function parseNotes(html,limit){
  const notes=[];const seen=new Set();
  const idRe=/"(?:noteId|id)"\s*:\s*"([0-9a-f]{20,32})"/g;let m;
  while((m=idRe.exec(html))&&notes.length<limit){
    const id=m[1];if(seen.has(id))continue;
    const around=html.slice(Math.max(0,m.index-3000),m.index+6000);
    const title=/"title"\s*:\s*"((?:\\.|[^"\\]){1,200})"/.exec(around)?.[1];
    const desc=/"desc"\s*:\s*"((?:\\.|[^"\\]){1,1000})"/.exec(around)?.[1];
    const nick=/"nickname"\s*:\s*"((?:\\.|[^"\\]){1,50})"/.exec(around)?.[1];
    const liked=/"likedCount"\s*:\s*"?([\d.]+[wW万]?)"?/.exec(around)?.[1];
    const xsec=/"xsecToken"\s*:\s*"([^"]+)"/.exec(around)?.[1];
    if(!title&&!desc)continue;
    seen.add(id);
    notes.push({id,title:title?unescapeStr(title).trim():"",desc:desc?unescapeStr(desc).trim():"",nickname:nick?unescapeStr(nick):"",likedCount:liked||"",
      link:`https://www.xiaohongshu.com/explore/${id}${xsec?`?xsec_token=${encodeURIComponent(xsec)}&xsec_source=pc_feed`:""}`});
  }
  return notes;
}
function formatNotes(notes,header){
  if(!notes.length)return `${header}\n（没有找到笔记，可能被登录墙/验证码挡住了）`;
  return header+"\n"+notes.map((n,i)=>`${i+1}. ${n.title||"(无标题)"}${n.nickname?` · @${n.nickname}`:""}${n.likedCount?` · ❤${n.likedCount}`:""}\n   ${(n.desc||"").replace(/\s+/g," ").slice(0,300)}\n   ${n.link}`).join("\n");
}
async function fetchPage(url){
  return cached(`page:${url}`,5*60*1000,async()=>{
    const res=await fetch(url,{headers:{"User-Agent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36","Accept":"text/html","Accept-Language":"zh-CN,zh;q=0.9"},redirect:"follow"});
    if(!res.ok)throw new Error(`小红书公开网页返回 HTTP ${res.status}（可能被限流/反爬）`);
    const html=await res.text();
    if(/验证码|安全验证|captcha/i.test(html.slice(0,30000))&&!html.includes("noteId"))throw new Error("小红书要求验证码，公开网页兜底暂时用不了");
    return html;
  });
}
async function searchNotes(query,limit){
  const url=`https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(query)}&source=web_search_result_notes`;
  return parseNotes(await fetchPage(url),limit);
}
async function homeFeed(limit){
  for(const url of ["https://www.xiaohongshu.com/explore","https://www.xiaohongshu.com/"]){
    try{const n=parseNotes(await fetchPage(url),limit);if(n.length)return n;}catch(e){/* try next */}
  }
  return [];
}

async function callTool(env,name,args={}){
  try{
    switch(name){
      case "xhs_status":return textResult([
        `公开网页兜底搜索：${fallbackOn(env)?"开（非官方，可能被登录墙/验证码挡住）":"关"}`,
        `首页流：${fallbackOn(env)?"公开发现页兜底（非本人个性化/关注流）":"关"}`,
        "没有的能力：官方 API（小红书不开放个人搜索接口）、本人关注流、点赞/收藏/评论/私信、发笔记。只读。",
      ].join("\n"));
      case "xhs_search_notes":{
        if(!fallbackOn(env))return textResult("公开网页兜底已关闭，小红书搜索用不了（无官方 API）。",true);
        const q=String(args.query||"").trim();if(!q)return textResult("缺少搜索词",true);
        return textResult(formatNotes(await searchNotes(q,clampLimit(args.limit)),`小红书公开网页搜索「${q}」（非官方兜底，结果可能不全）：`));
      }
      case "xhs_home_feed":{
        if(!fallbackOn(env))return textResult("首页流只有公开网页兜底版，当前已关闭。",true);
        return textResult(formatNotes(await homeFeed(clampLimit(args.limit)),"小红书首页流（公开发现页兜底，非本人个性化/关注流）："));
      }
      case "xhs_note_detail":{
        if(!fallbackOn(env))return textResult("公开网页兜底已关闭。",true);
        const url=String(args.url||"").trim();
        if(!/^https:\/\/(www\.)?xiaohongshu\.com\/(explore|discovery\/item)\//.test(url))return textResult("只接受小红书 explore 分享链接，不要 search_result 链接。",true);
        const notes=parseNotes(await fetchPage(url),1);
        if(!notes.length)return textResult("没读到这篇笔记，可能需要登录或链接的 xsec_token 已过期。",true);
        const n=notes[0];
        return textResult(`《${n.title||"无标题"}》${n.nickname?` · @${n.nickname}`:""}\n${n.desc}\n${url}`);
      }
      default:return textResult(`未知工具：${name}`,true);
    }
  }catch(e){return textResult(String(e?.message||e),true);}
}
function authorized(req,env,url){
  if(!env.MCP_API_KEY)return true;
  const bearer=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
  const hk=req.headers.get("x-api-key")||"";
  const pk=decodeURIComponent(url.pathname.replace(/^\/mcp\/?/,""));
  return bearer===env.MCP_API_KEY||hk===env.MCP_API_KEY||pk===env.MCP_API_KEY;
}
async function handleMcp(req,env,url){
  if(!authorized(req,env,url))return json({jsonrpc:"2.0",id:null,error:{code:-32001,message:"Unauthorized: MCP_API_KEY 不对或没带"}},401);
  let body;try{body=await req.json();}catch{return json({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Parse error"}},400);}
  const msgs=Array.isArray(body)?body:[body];const replies=[];
  for(const msg of msgs){
    const{id,method,params}=msg||{};const notif=id===undefined||id===null;
    try{
      let result;
      switch(method){
        case "initialize":result={protocolVersion:SUPPORTED_PROTOCOLS.includes(params?.protocolVersion)?params.protocolVersion:"2025-03-26",capabilities:{tools:{}},serverInfo:{name:"xiaohongshu-mcp",version:"1.0.0"},instructions:"小红书只读工具：搜索笔记、公开首页流、读分享链接。先调 xhs_status；结果注明公开网页来源；不要编造笔记内容，没查到就说没查到。"};break;
        case "notifications/initialized":case "notifications/cancelled":continue;
        case "ping":result={};break;
        case "tools/list":result={tools:TOOLS};break;
        case "tools/call":result=await callTool(env,params?.name,params?.arguments||{});break;
        default:if(!notif)replies.push({jsonrpc:"2.0",id,error:{code:-32601,message:`Method not found: ${method}`}});continue;
      }
      if(!notif)replies.push({jsonrpc:"2.0",id,result});
    }catch(e){if(!notif)replies.push({jsonrpc:"2.0",id,error:{code:-32603,message:String(e?.message||e)}});}
  }
  if(!replies.length)return new Response(null,{status:202,headers:corsHeaders()});
  return json(Array.isArray(body)?replies:replies[0],200,{"Mcp-Session-Id":req.headers.get("mcp-session-id")||crypto.randomUUID()});
}
export default{async fetch(req,env){
  const url=new URL(req.url);
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:corsHeaders()});
  if(url.pathname==="/"||url.pathname==="/health")return json({ok:true,name:"xiaohongshu-mcp",mcp:`${url.origin}/mcp`,tools:TOOLS.map(t=>t.name),home_feed:fallbackOn(env)?"public-web-fallback":"off",public_fallback:fallbackOn(env),mcp_key_set:Boolean(env.MCP_API_KEY)});
  if(url.pathname==="/mcp"||url.pathname.startsWith("/mcp/")){
    if(req.method!=="POST")return json({jsonrpc:"2.0",id:null,error:{code:-32000,message:"Use POST for MCP"}},405);
    return handleMcp(req,env,url);
  }
  return new Response("Not Found",{status:404,headers:corsHeaders()});
}};
