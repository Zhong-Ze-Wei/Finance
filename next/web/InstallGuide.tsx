import { Smartphone } from 'lucide-react';

// Do not preserve invitation tokens, queries or the current account in the
// installation URL. The manifest always opens the holding overview.
export function InstallGuide() {
  return <details className="ph-install">
    <summary><Smartphone size={16}/>添加到手机主屏幕</summary>
    <p>iPhone 上用 Safari 打开，点分享，选「添加到主屏幕」。有「作为网页 App 打开」时请启用。</p>
    <p>安卓手机用 Chrome 打开，点右上角菜单，选「添加到主屏幕」或「安装应用」。</p>
    <p>从图标打开即可查看持仓。获取最新净值需要联网。</p>
  </details>;
}
