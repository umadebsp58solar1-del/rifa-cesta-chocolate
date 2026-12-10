const provider = 'https://api.checkout.infinitepay.io';
const providerId = /^[a-z0-9_-]{1,160}$/i;

export function checkoutConfig() {
  const handle = process.env.INFINITEPAY_HANDLE?.trim().replace(/^\$/, '');
  const key = process.env.INFINITEPAY_API_KEY?.trim() || process.env.Rifa_bolo?.trim();
  const site = process.env.INFINITEPAY_SITE_URL;
  if (!handle || !key || !site || !URL.canParse(site)) return null;
  const url = new URL(site);
  if (url.protocol !== 'https:' || url.href !== url.origin + '/') return null;
  return { handle, key, origin: url.origin };
}

async function request(path, config, data) {
  const response = await fetch(provider + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': config.key },
    body: JSON.stringify({ handle: config.handle, ...data }),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`InfinitePay ${path} HTTP ${response.status}`);
  return response.json();
}

export async function createCheckout(config, booking) {
  const result = await request('/links', config, {
    items: [{ quantity: 1, price: booking.amount_cents, description: 'Reserva de números da rifa' }],
    order_nsu: booking.id,
    redirect_url: new URL('/?checkout=retorno', config.origin).href,
    webhook: { url: new URL('/api/raffle?action=infinitepay-webhook', config.origin).href, events: ['paid'] },
    options: {
      valid_until: new Date(booking.expires_at).toISOString(),
      single_payment: true,
      require_delivery_address: false,
      payment_methods_enabled: ['credit_card', 'pix'],
    },
  });
  if (!result.url || typeof result.url !== 'string' || !URL.canParse(result.url)) {
    throw new Error('InfinitePay did not return a checkout URL');
  }
  const url = new URL(result.url);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.infinitepay.io') || url.username || url.password) {
    throw new Error('InfinitePay returned an unexpected checkout URL');
  }
  return url.href;
}

export function paymentReferences(body, isWebhook) {
  const order = body?.order_nsu;
  const transaction = body?.transaction_nsu;
  const slug = isWebhook ? body?.invoice_slug : body?.slug;
  if (![order, transaction, slug].every(value => typeof value === 'string' && providerId.test(value))) return null;
  return { order_nsu: order, transaction_nsu: transaction, slug };
}

export async function checkPayment(config, references) {
  const payment = await request('/payment_check', config, references);
  if (payment.success !== true || payment.paid !== true) return null;
  if (!Number.isInteger(payment.amount) || !Number.isInteger(payment.paid_amount) ||
    payment.amount < 0 || payment.paid_amount < 0) throw new Error('InfinitePay returned invalid amounts');
  return payment;
}
