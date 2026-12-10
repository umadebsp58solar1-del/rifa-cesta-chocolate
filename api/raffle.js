import { checkoutConfig, createCheckout, paymentReferences, checkPayment } from '../lib/infinitepay.js';

const COOKIE = 'raffle_admin';
const checkoutEnabledForNew = process.env.INFINITEPAY_NEW_RESERVATIONS === 'true';
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const filters = new Set(['pending', 'paid', 'review', 'expired', 'cancelled', 'all']);
const adminIds = new Set([process.env.ADMIN_USER_ID, ...(process.env.ADMIN_USER_IDS ?? '').split(',')]
  .map(value => value?.trim().toLowerCase())
  .filter(value => UUID.test(value ?? '')));

function isAdminId(id) {
  return typeof id === 'string' && adminIds.has(id.toLowerCase());
}

const errors = {
  invalid: [400, 'Confira os dados e os números selecionados.'],
  unavailable: [409, 'Alguns números acabaram de ficar indisponíveis. Confira sua seleção e tente novamente.'],
  reassigned: [409, 'Ao menos um número desta reserva já foi atribuído novamente. Confira o pagamento e contate o participante.'],
  expired: [409, 'O prazo da reserva terminou ou ela já foi liberada.'],
  closed: [409, 'As reservas estão fechadas.'],
  no_pix: [409, 'Informe a chave Pix antes de abrir as reservas.'],
  total_locked: [409, 'O total de números fica fixo após a primeira reserva.'],
  stale: [409, 'A campanha foi alterada em outra sessão. Recarregue os dados antes de editar.'],
  draw_insufficient: [409, 'São necessários pelo menos dois participantes com números pagos.'],
  checkout_retry: [503, 'A cobrança ainda está sendo preparada. Tente novamente com os mesmos dados em instantes.'],
  checkout_conflict: [409, 'Este pagamento precisa ser conferido pela organização.'],
  checkout_minimum: [400, 'O valor mínimo para pagar pelo checkout é R$ 1,00.'],
  missing: [404, 'Reserva não encontrada.'],
};

function authHeaders(token) {
  const headers = { apikey: process.env.SUPABASE_PUBLISHABLE_KEY };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function rpc(name, args = {}) {
  const key = process.env.SUPABASE_SECRET_KEY || process.env.RIFA_KEY;
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (key?.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`RPC ${name} HTTP ${response.status}`);
  return response.json();
}

function campaignSettings(body) {
  const textLimits = { title: 90, subtitle: 280, organizer: 100, draw_label: 100, pix_key: 140, pix_recipient: 100 };
  const numberLimits = {
    price_cents: [1, 100000], total_numbers: [1, 1000], max_per_reservation: [1, 1000],
    hold_minutes: [5, 1440], revision: [0, 2147483646],
  };
  if (!body || typeof body !== 'object' || typeof body.is_open !== 'boolean') return null;
  const settings = { is_open: body.is_open };
  for (const [field, limit] of Object.entries(textLimits)) {
    if (typeof body[field] !== 'string') return null;
    const value = body[field].trim();
    if (value.length > limit || (!field.startsWith('pix_') && !value)) return null;
    settings[field] = value;
  }
  for (const [field, [min, max]] of Object.entries(numberLimits)) {
    const value = body[field];
    if (!Number.isInteger(value) || value < min || value > max) return null;
    settings[field] = value;
  }
  if (settings.max_per_reservation > settings.total_numbers) return null;
  if (body.contact_phone !== null && (typeof body.contact_phone !== 'string' || !/^55\d{10,11}$/.test(body.contact_phone))) return null;
  settings.contact_phone = body.contact_phone;
  for (const field of ['prize_one', 'prize_two', 'prize_two_note', 'prize_weight']) {
    if (!Object.hasOwn(body, field)) continue;
    const value = typeof body[field] === 'string' ? body[field].trim() : null;
    if (value === null || value.length > 100 || (!value && ['prize_one', 'prize_two'].includes(field))) return null;
    settings[field] = value;
  }
  if (Object.hasOwn(body, 'image_webp')) {
    const image = body.image_webp;
    if (image !== null) {
      if (typeof image !== 'string' || image.length > 400000 || image.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) return null;
      const bytes = Buffer.from(image, 'base64');
      if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return null;
    }
    settings.image_webp = image;
  }
  return settings;
}

function sendResult(res, result, success = 200) {
  if (!result?.error) return res.status(success).json(result);
  const [status, message] = errors[result.error] ?? [500, 'Não foi possível concluir a operação.'];
  return res.status(status).json({ ...result, message });
}

function setCookie(res, token, age) {
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/api/raffle; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`);
}

async function isAdminToken(token) {
  if (!token || !adminIds.size) return false;
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: authHeaders(token),
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 401 || response.status === 403) return false;
  if (!response.ok) throw new Error(`Auth user HTTP ${response.status}`);
  const user = await response.json();
  return isAdminId(user.id);
}

function isAdmin(req) {
  const token = req.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  return isAdminToken(token);
}

async function authRequest(path, method, body, token) {
  return fetch(`${process.env.SUPABASE_URL}/auth/v1/${path}`, {
    method,
    headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
}

function recoveryHash(value) {
  if (typeof value !== 'string' || value.length > 4096 || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.origin !== new URL(process.env.SUPABASE_URL).origin ||
    url.pathname !== '/auth/v1/verify' || url.searchParams.get('type') !== 'recovery') return null;
  const token = url.searchParams.get('token');
  return token && /^[a-z0-9_-]{20,256}$/i.test(token) ? token : null;
}

async function recover(req, res) {
  const email = req.body?.email;
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ message: 'Informe um e-mail válido.' });
  }
  const productionHost = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const origin = process.env.RAFFLE_SITE_URL || (productionHost && `https://${productionHost}`);
  if (!origin) throw new Error('Recovery callback not configured');
  const callback = new URL('/admin', origin).href;
  const params = new URLSearchParams({ redirect_to: callback });
  const response = await authRequest(`recover?${params}`, 'POST', { email: email.trim() });
  if (response.status === 429) {
    return res.status(429).json({ message: 'Aguarde alguns minutos antes de solicitar outro link.' });
  }
  if (!response.ok) throw new Error(`Auth recovery HTTP ${response.status}`);
  return res.status(200).json({ ok: true });
}

async function resetPassword(req, res) {
  const { password, token: inputToken, link } = req.body ?? {};
  if (typeof password !== 'string' || password.length < 8 || password.length > 72 ||
    Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ message: 'Use uma senha de 8 a 72 caracteres simples.' });
  }
  const rejected = () => res.status(401).json({
    message: 'Este link de recuperação é inválido, expirou ou já foi usado. Solicite um novo.',
  });
  let token = inputToken;
  if (!token) {
    const tokenHash = recoveryHash(link);
    if (!tokenHash) return rejected();
    const verification = await authRequest('verify', 'POST', { type: 'recovery', token_hash: tokenHash });
    if ([400, 401, 403, 422].includes(verification.status)) return rejected();
    if (verification.status === 429) {
      return res.status(429).json({ message: 'Aguarde alguns minutos e tente novamente.' });
    }
    if (!verification.ok) throw new Error(`Auth recovery verification HTTP ${verification.status}`);
    token = (await verification.json()).access_token;
  }
  if (typeof token !== 'string' || token.length > 4096 ||
    !/^[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+$/i.test(token) || !await isAdminToken(token)) {
    return rejected();
  }

  const response = await authRequest('user', 'PUT', { password }, token);
  if (response.status === 429) {
    return res.status(429).json({ message: 'Aguarde alguns minutos e tente novamente.' });
  }
  if ([401, 403].includes(response.status)) return rejected();
  if ([400, 422].includes(response.status)) {
    return res.status(400).json({ message: 'Escolha uma senha forte e diferente da senha atual.' });
  }
  if (!response.ok) throw new Error(`Auth password update HTTP ${response.status}`);
  setCookie(res, '', 0);
  return res.status(200).json({ ok: true });
}

async function checkoutBooking(booking, config) {
  if (booking.error || booking.payment_method !== 'infinitepay' || booking.status === 'paid' || booking.checkout_url) {
    return booking;
  }
  if (!config) return { error: 'checkout_retry' };
  const claim = await rpc('raffle_checkout_claim', { p_id: booking.id });
  if (claim.error) return claim;
  if (claim.url) return { ...booking, checkout_url: claim.url };
  const url = await createCheckout(config, booking);
  const saved = await rpc('raffle_checkout_save', { p_id: booking.id, p_url: url });
  if (!saved?.url) throw new Error('Checkout URL could not be saved');
  return { ...booking, checkout_url: saved.url };
}

async function reconcileCheckout(req, res, isWebhook) {
  const refs = paymentReferences(req.body, isWebhook);
  if (!refs || !UUID.test(refs.order_nsu)) return sendResult(res, { error: 'invalid' });
  const order = await rpc('raffle_checkout_order', { p_id: refs.order_nsu });
  if (!order) return isWebhook ? res.status(200).json({ ok: true }) : sendResult(res, { error: 'missing' });
  if (order.transaction === refs.transaction_nsu) {
    return res.status(200).json({ status: order.review ? 'review' : 'paid' });
  }
  const config = checkoutConfig();
  if (!config) return sendResult(res, { error: 'checkout_retry' });
  const payment = await checkPayment(config, refs);
  if (!payment) {
    return isWebhook ? sendResult(res, { error: 'checkout_retry' }) : res.status(200).json({ status: 'pending' });
  }
  return sendResult(res, await rpc('raffle_checkout_confirm', {
    p_id: refs.order_nsu,
    p_transaction: refs.transaction_nsu,
    p_amount: payment.amount,
    p_paid_amount: payment.paid_amount,
  }));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const action = query.get('action') ?? 'state';
    if (req.method === 'POST' &&
      (!req.headers['content-type']?.startsWith('application/json') ||
       (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) ||
       req.headers['sec-fetch-site'] === 'cross-site')) {
      return res.status(403).json({ message: 'Origem da solicitação inválida.' });
    }

    if (action === 'state' && req.method === 'GET') {
      const current = await rpc('raffle_public_state');
      return sendResult(res, { ...current, payment_checkout: checkoutEnabledForNew && Boolean(checkoutConfig()) });
    }

    if (action === 'image' && req.method === 'GET') {
      const image = await rpc('raffle_image');
      if (!image) {
        res.statusCode = 302;
        res.setHeader('Location', '/assets/bolos-acamps.webp');
        return res.end();
      }
      res.setHeader('Content-Type', 'image/webp');
      return res.end(Buffer.from(image, 'base64'));
    }

    if (action === 'reserve' && req.method === 'POST') {
      const { id, name, phone, numbers } = req.body ?? {};
      if (typeof id !== 'string' || !UUID.test(id) || typeof name !== 'string' ||
        name.trim().length < 2 || name.trim().length > 100 || typeof phone !== 'string' ||
        !/^\d{10,11}$/.test(phone) || !Array.isArray(numbers) ||
        numbers.length < 1 || numbers.length > 1000 ||
        numbers.some(number => !Number.isInteger(number) || number < 1 || number > 1000)) {
        return sendResult(res, { error: 'invalid' });
      }
      const config = checkoutConfig();
      const booking = await rpc('raffle_reserve', {
        p_id: id, p_name: name, p_phone: phone, p_numbers: numbers, p_checkout: checkoutEnabledForNew && Boolean(config),
      });
      return sendResult(res, await checkoutBooking(booking, config), 201);
    }

    if (['infinitepay-webhook', 'verify-payment'].includes(action) && req.method === 'POST') {
      return await reconcileCheckout(req, res, action === 'infinitepay-webhook');
    }

    if (action === 'recover' && req.method === 'POST') return await recover(req, res);
    if (action === 'reset-password' && req.method === 'POST') return await resetPassword(req, res);

    if (action === 'login' && req.method === 'POST') {
      const { email, password } = req.body ?? {};
      if (typeof email !== 'string' || email.length > 254 ||
        typeof password !== 'string' || password.length > 1024 || !password) {
        return res.status(400).json({ message: 'Informe e-mail e senha.' });
      }
      const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
        signal: AbortSignal.timeout(8000),
      });
      if (response.status === 429) return res.status(429).json({ message: 'Muitas tentativas. Aguarde e tente novamente.' });
      if ([400, 401, 403, 422].includes(response.status)) {
        return res.status(401).json({ message: 'E-mail ou senha inválidos.' });
      }
      if (!response.ok) throw new Error(`Auth token HTTP ${response.status}`);
      const session = await response.json();
      if (!isAdminId(session.user?.id)) {
        return res.status(401).json({ message: 'E-mail ou senha inválidos.' });
      }
      setCookie(res, session.access_token, session.expires_in);
      return res.status(200).json({ ok: true });
    }

    if (action === 'logout' && req.method === 'POST') {
      setCookie(res, '', 0);
      return res.status(200).json({ ok: true });
    }

    if (action === 'draw' && ['GET', 'POST'].includes(req.method)) {
      if (!await isAdmin(req)) return res.status(401).json({ message: 'Entre para acessar o painel.' });
      const operation = req.method === 'POST' ? 'raffle_admin_run_draw' : 'raffle_admin_draw_state';
      return sendResult(res, await rpc(operation));
    }

    if (action === 'config' && ['GET', 'POST'].includes(req.method)) {
      if (!await isAdmin(req)) return res.status(401).json({ message: 'Entre para acessar o painel.' });
      if (req.method === 'GET') return sendResult(res, await rpc('raffle_admin_config'));
      const settings = campaignSettings(req.body);
      if (!settings) return sendResult(res, { error: 'invalid' });
      return sendResult(res, await rpc('raffle_admin_save', { p_settings: settings }));
    }

    if ((action === 'list' && req.method === 'GET') || (action === 'update' && req.method === 'POST')) {
      if (!await isAdmin(req)) return res.status(401).json({ message: 'Entre para acessar o painel.' });
      if (action === 'list') {
        const status = query.get('status') ?? 'pending';
        const page = Number(query.get('page') ?? 0);
        if (!filters.has(status) || !Number.isInteger(page) || page < 0 || page > 100000) {
          return sendResult(res, { error: 'invalid' });
        }
        return sendResult(res, await rpc('raffle_admin_list', { p_status: status, p_page: page }));
      }
      const { id, operation } = req.body ?? {};
      if (typeof id !== 'string' || !UUID.test(id) || !['confirm', 'cancel'].includes(operation)) {
        return sendResult(res, { error: 'invalid' });
      }
      return sendResult(res, await rpc('raffle_admin_update', { p_id: id, p_action: operation }));
    }
    return res.status(404).json({ message: 'Operação não encontrada.' });
  } catch (error) {
    console.error(error.message);
    return res.status(503).json({ message: 'Serviço temporariamente indisponível. Tente novamente.' });
  }
}
