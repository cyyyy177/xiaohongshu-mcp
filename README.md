# 小红书 MCP（xiaohongshu-mcp）

给小手机（糯米机/糯叽机）用的小红书只读 MCP，Cloudflare Worker，Streamable HTTP。
仿 threads-mcp。

## 工具
- `xhs_status` 查能力
- `xhs_search_notes` 关键词搜笔记
- `xhs_home_feed` 公开发现页首页流
- `xhs_note_detail` 读 explore 分享链接

## 限制（先说清）
- 小红书**没有**开放给个人的官方搜索/首页流 API，本版全靠公开网页兜底，非官方。
- 公开页经常登录墙/验证码/反爬，Cloudflare 出口 IP 更容易被挡，可能搜不到。
- 首页流**不是**本人个性化推荐/关注流，没登录没 cookie。
- 只读：不能点赞/收藏/评论/私信/发笔记。
- 笔记链接一律给 explore 分享链接，不给 search_result；详情常需 xsec_token，过期打不开。
- 要稳定就得绑账号 cookie（等于登录凭证，风险大，本版不做）。

## 部署
1. GitHub 仓库 `cyyyy177/xiaohongshu-mcp` 连接 Cloudflare Worker `xiaohongshu-mcp`，branch main，deploy `npx wrangler deploy`。
2. Worker Settings → Variables and Secrets 新增 Secret `MCP_API_KEY`（随机串）。
3. 验证 `https://xiaohongshu-mcp.imnotcyyyy.workers.dev/health` 返回 ok:true、4 个工具。

## 小手机填法
名称
```
小红书
```
服务 URL
```
https://xiaohongshu-mcp.imnotcyyyy.workers.dev/mcp
```
身份验证选 Bearer，密钥填部署时设的 MCP_API_KEY。模式选工具，其他不勾（缓存可开）。
跟 char 说：「去小红书搜一下 TWS」「刷一下小红书首页」即可。
