const w = window as any;
export const getPushState = async () => w.state;
export const requestNotificationPermission = async () => { await new Promise(r => setTimeout(r, 300)); Object.defineProperty(Notification, 'permission', { configurable: true, get: () => w.after ?? 'granted' }); w.calls = (w.calls ?? 0) + 1; return w.result; };
