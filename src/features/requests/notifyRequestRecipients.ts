import { flushPush } from '../../services/notifications';

// Push is secondary. The server derives recipients from the persisted inbox.
export async function notifyRequestRecipients(requestId?: string) {
  if (requestId) await flushPush();
}
