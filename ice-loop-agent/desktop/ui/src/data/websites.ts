// v3（C-02）：wechat / tapnow 为固定站点会话；web 为当前公众号的通用网页会话。三者 Cookie 互不共享，也不跨公众号共享。
// v3.29：xiaohongshu 为小红书创作服务平台的固定会话（同样按公众号隔离）。
export type Website = 'tapnow' | 'wechat' | 'xiaohongshu' | 'douyin' | 'web';
export const WEBSITE_EVENT = 'ice:open-website';
/** v3.30：channel 为平台账号别名（chan-…），小红书/抖音按账号各自登录；label 只用于界面提示。 */
export type WebsiteRequest = { site: Website; url?: string; channel?: string; label?: string };
export function openWebsite(site: Website, url?: string, channel?: { id: string; label: string }) {
  window.dispatchEvent(new CustomEvent<WebsiteRequest>(WEBSITE_EVENT, { detail: { site, url, channel: channel?.id, label: channel?.label } }));
}
/** 收藏地址按域名进入对应会话：公众号后台/TapNow 走各自的固定会话，其余走通用网页会话。 */
export function siteForUrl(url: string): Website {
  try {
    const host = new URL(url).hostname;
    if (host === 'mp.weixin.qq.com') return 'wechat';
    if (host === 'tapnow.media' || host.endsWith('.tapnow.media')) return 'tapnow';
    if (host === 'creator.xiaohongshu.com') return 'xiaohongshu';
    if (host === 'creator.douyin.com') return 'douyin';
  } catch { /* 无效地址交给浏览器层拒绝 */ }
  return 'web';
}
