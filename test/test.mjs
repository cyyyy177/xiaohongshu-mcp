import worker from "../src/index.js";
let failures=0;const check=(n,c,e="")=>{console.log(`${c?"PASS":"FAIL"} ${n}${e?" — "+e:""}`);if(!c)failures++;};
const realFetch=globalThis.fetch;
globalThis.fetch=async(input)=>{
  const url=String(input?.url||input);
  if(url.includes("search_result")||url.includes("/explore")){
    const html=`<html><script>window.__INITIAL_STATE__={"noteId":"65a1b2c3d4e5f60718293a4b","title":"测试笔记 TWS","desc":"正文内容","nickname":"小红薯","likedCount":"123","xsecToken":"tok123"}</script></html>`;
    return new Response(html,{headers:{"Content-Type":"text/html"}});
  }
  throw new Error("unexpected "+url);
};
async function mcp(env,body,headers={}){
  const res=await worker.fetch(new Request("https://x.workers.dev/mcp",{method:"POST",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(body)}),env);
  const t=await res.text();return{status:res.status,headers:res.headers,body:t?JSON.parse(t):null};
}
const env={MCP_API_KEY:"test-key",XHS_PUBLIC_FALLBACK:"1"};const auth={Authorization:"Bearer test-key"};
{
  const res=await worker.fetch(new Request("https://x.workers.dev/health"),env);const j=await res.json();
  check("health",res.status===200&&j.ok&&j.tools.length===4&&j.home_feed==="public-web-fallback");
  const opt=await worker.fetch(new Request("https://x.workers.dev/mcp",{method:"OPTIONS"}),env);
  check("CORS",opt.status===204&&(opt.headers.get("access-control-expose-headers")||"").includes("Mcp-Session-Id"));
  const r=await mcp(env,{jsonrpc:"2.0",id:1,method:"tools/list"});
  check("unauthorized",r.status===401);
  const l=await mcp(env,{jsonrpc:"2.0",id:2,method:"tools/list"},auth);
  check("tools/list",l.body.result.tools.length===4);
  const s=await mcp(env,{jsonrpc:"2.0",id:3,method:"tools/call",params:{name:"xhs_search_notes",arguments:{query:"TWS"}}},auth);
  const t=s.body.result.content[0].text;
  check("search share link",t.includes("测试笔记")&&t.includes("/explore/65a1")&&!t.includes("search_result"),t.split("\n")[1]||"");
  const h=await mcp(env,{jsonrpc:"2.0",id:4,method:"tools/call",params:{name:"xhs_home_feed",arguments:{}}},auth);
  check("home feed",h.body.result.content[0].text.includes("非本人"));
  const d=await mcp(env,{jsonrpc:"2.0",id:5,method:"tools/call",params:{name:"xhs_note_detail",arguments:{url:"https://www.xiaohongshu.com/search_result?keyword=x"}}},auth);
  check("reject search_result",d.body.result.isError===true);
  const off=await mcp({...env,XHS_PUBLIC_FALLBACK:"0"},{jsonrpc:"2.0",id:6,method:"tools/call",params:{name:"xhs_home_feed",arguments:{}}},auth);
  check("fallback off",off.body.result.isError===true);
}
globalThis.fetch=realFetch;
console.log(failures?`\n${failures} FAILURES`:"\nALL PASS");process.exit(failures?1:0);
