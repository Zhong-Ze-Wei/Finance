import { api, json } from './api.ts';

export function browserBlocker(): string | undefined {
  if (!window.isSecureContext) return '本机通知需要 HTTPS。请通过站点的安全地址打开持仓观察。';
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const installed = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone;
  if (ios && !installed) return 'iPhone 或 iPad 需使用 iOS / iPadOS 16.4 或以上。用 Safari 打开，轻点分享，选「添加到主屏幕」，再从新图标打开并登录。';
  if (!('Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator)) {
    return '这个浏览器不支持本机推送。请用系统浏览器打开，或选择微信、Bark 等渠道。';
  }
  if (Notification.permission === 'denied') return '通知已被阻止。请在浏览器的网站权限和系统通知中允许持仓观察，然后重新打开页面。';
}

function timeout<T>(promise: Promise<T>, ms: number, reason: string) {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(reason)), ms);
    promise.then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
}

// An older cached shell may be active while the push-capable worker installs.
async function handlesPush(worker: ServiceWorker) {
  const { port1, port2 } = new MessageChannel();
  try {
    const answer = new Promise<boolean>(resolve => {
      port1.onmessage = event => resolve(event.data === 'finance-push-v1');
      worker.postMessage('finance-push-capability', [port2]);
    });
    return await timeout(answer, 1300, '等待通知组件响应');
  } catch { return false; }
  finally { port1.close(); }
}

async function pushWorker() {
  const scope = new URL(import.meta.env.BASE_URL, location.href);
  const registration = await navigator.serviceWorker.register(new URL('finance-shell.js',scope), {
    scope:scope.href,updateViaCache:'none',
  });
  if (registration.scope !== scope.href) throw new Error('scope');
  if (registration.active?.state==='activated' && await handlesPush(registration.active)) return registration;
  if (!registration.installing && !registration.waiting) await registration.update();
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) throw new Error('worker');
  if (worker.state!=='activated') {
    const activated = new Promise<void>((resolve,reject) => {
      function changed() {
        if (worker!.state==='redundant' || worker!.state==='activated') {
          worker!.removeEventListener('statechange',changed);
          if (worker!.state==='activated') resolve();
          else reject(new Error('stale'));
        }
      }
      worker.addEventListener('statechange',changed);
      changed();
    });
    await activated;
  }
  if (!await handlesPush(worker)) throw new Error('update');
  return registration;
}

export async function connectBrowser(reconnect: boolean) {
  const blocker = browserBlocker();
  if (blocker) throw new Error(blocker);
  // Permission is requested synchronously from the submit gesture, never on page load.
  const granted = Notification.permission === 'granted' || await Notification.requestPermission() === 'granted';
  if (!granted) throw new Error('尚未获得通知权限。你可以稍后再试，也可以改用微信。');
  const { publicKey } = await api<{publicKey:string}>('/channels/device-key', json({}));
  const key = Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0));
  const waiting = '通知组件尚未更新，请联网刷新后重试。';
  let registration: ServiceWorkerRegistration;
  try { registration = await timeout(pushWorker(), 12000, waiting); }
  catch { throw new Error(waiting); }
  let sub = await registration.pushManager.getSubscription();
  if (sub) {
    const stored = sub.options.applicationServerKey;
    const matches = stored?.byteLength === key.length && new Uint8Array(stored).every((v, i) => key[i] === v);
    if (!matches || reconnect) {
      const warning = matches ? '重新连接会让本机原有订阅失效，继续吗？' :
        '本机已连接其他工作区。换绑会停止接收该工作区的本机通知，确定切换吗？';
      if (!window.confirm(warning)) throw new Error('已取消，未更改设备订阅。');
      await sub.unsubscribe();
      sub = null;
    }
  }
  if (!sub) {
    try {
      sub = await timeout(registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }), 16000, '订阅超时');
    } catch { throw new Error('设备无法连接浏览器的推送服务。请检查通知权限和网络，或改用微信。'); }
  }
  return { subscription: sub.toJSON(), applicationKey: publicKey };
}
