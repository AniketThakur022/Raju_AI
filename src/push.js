// Web Push (VAPID). No Firebase project is needed: browsers' push services
// accept VAPID-signed requests directly.

import { sendNotification as webPushSend, generateVAPIDKeys } from 'web-push';

/**
 * @param {object} opts
 * @param {ReturnType<import('./store.js').openStore>} opts.store
 * @param {{vapidSubject:string, vapidPublicKey?:string, vapidPrivateKey?:string, httpsProxy?:string}} opts.config
 * @param {Function} [opts.sendNotification] injectable for tests (defaults to web-push)
 */
export function createPush({ store, config, sendNotification = webPushSend, logger = console }) {
  let keys;
  if (config.vapidPublicKey && config.vapidPrivateKey) {
    keys = { publicKey: config.vapidPublicKey, privateKey: config.vapidPrivateKey };
  } else {
    const saved = store.getMeta('vapid_keys');
    if (saved) keys = JSON.parse(saved);
    else {
      keys = generateVAPIDKeys();
      store.setMeta('vapid_keys', JSON.stringify(keys));
      logger.info?.('[push] generated a new VAPID key pair and stored it in the database');
    }
  }

  async function send(subscription, payload) {
    const options = {
      TTL: 12 * 60 * 60,
      urgency: 'high',
      timeout: 15_000,
      vapidDetails: { subject: config.vapidSubject, publicKey: keys.publicKey, privateKey: keys.privateKey },
    };
    if (config.httpsProxy) options.proxy = config.httpsProxy;
    if (config.pushAgent) options.agent = config.pushAgent;
    return sendNotification(
      { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
      JSON.stringify(payload),
      options,
    );
  }

  return { publicKey: keys.publicKey, send };
}

/** Delivers a stored inbox message to all of a user's devices. Never throws. */
export function createNotifier({ store, push, render, clock = () => Date.now(), logger = console }) {
  return async function notify(userId, messageId) {
    const subs = store.subscriptionsFor(userId);
    if (!subs.length) return { sent: 0, failed: 0 };
    const user = store.getUser(userId);
    const msg = store.getMessage(messageId);
    if (!user || !msg) return { sent: 0, failed: 0 };
    const r = render(msg, user, clock());
    const payload = {
      title: r.title === 'Raju' ? 'Raju' : `Raju: ${r.title}`,
      body: r.text,
      tag: msg.task_id ? `task-${msg.task_id}` : `msg-${msg.id}`,
      url: `/?m=${msg.id}`,
      messageId: msg.id,
    };
    let sent = 0;
    let failed = 0;
    await Promise.all(
      subs.map(async (sub) => {
        try {
          await push.send(sub, payload);
          sent++;
        } catch (err) {
          failed++;
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            store.deleteSubscription(sub.endpoint);
          } else {
            logger.warn?.(`[push] send failed (${err?.statusCode ?? err?.code ?? 'error'}): ${err?.message ?? err}`);
          }
        }
      }),
    );
    return { sent, failed };
  };
}
