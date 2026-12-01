import * as React from 'react';
import { useCurrentAccount } from '../data/client';
import { WEBSITE_EVENT, type Website } from '../data/websites';
const BrowserWorkspace = React.lazy(() => import('../features/assets/BrowserWorkspace').then(module => ({ default: module.BrowserWorkspace })));
const SITES: readonly Website[] = ['tapnow', 'wechat', 'xiaohongshu', 'douyin', 'web'];
const CHANNEL_SITES: readonly Website[] = ['xiaohongshu', 'douyin'];
type Target = { site: Website; url?: string; nonce: number; channel?: string; label?: string };
export function BrowserHost() {
  const [target, setTarget] = React.useState<Target | null>(null);
  const account = useCurrentAccount();
  React.useEffect(() => { setTarget(null); }, [account]);
  React.useEffect(() => {
    // 兼容旧调用（字符串站点）与 v3 调用（{site,url}）；未知站点忽略。
    const show = (value: unknown) => {
      const detail = typeof value === 'string' ? { site: value } : value as { site?: unknown; url?: unknown; channel?: unknown; label?: unknown } | null;
      const site = detail?.site;
      if (typeof site !== 'string' || !SITES.includes(site as Website)) return;
      const url = typeof detail?.url === 'string' && detail.url.startsWith('https://') ? detail.url : undefined;
      const channel = CHANNEL_SITES.includes(site as Website) && typeof detail?.channel === 'string' && /^chan-[0-9a-f]{12}$/.test(detail.channel)
        ? detail.channel : undefined;
      const label = channel && typeof detail?.label === 'string' ? detail.label.slice(0, 30) : undefined;
      setTarget({ site: site as Website, url, nonce: Date.now(), channel, label });
    };
    const listener = (event: Event) => show((event as CustomEvent).detail);
    window.addEventListener(WEBSITE_EVENT, listener);
    const subscribe = window.ice?.onBrowserRoute;
    const off = typeof subscribe === 'function' ? (subscribe as (callback: (value: string) => void) => () => void)(show) : undefined;
    return () => { window.removeEventListener(WEBSITE_EVENT, listener); off?.(); };
  }, []);
  return target ? <React.Suspense fallback={null}><BrowserWorkspace key={account} site={target.site} channel={target.channel} channelLabel={target.label} pendingUrl={target.url} pendingNonce={target.nonce}
    onSite={(site, url) => setTarget({ site, url, nonce: Date.now() })} onClose={() => setTarget(null)} /></React.Suspense> : null;
}
