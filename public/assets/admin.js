import { api, date, el, message, money, numberLabel } from './shared.js';

const login = el('login');
const loginForm = el('login-form');
const dashboard = el('dashboard');
const filter = el('status-filter');
const feedback = el('dashboard-message');
const statuses = { pending: 'Aguardando Pix', paid: 'Pago', review: 'Pagamento em revisão', expired: 'Expirado', cancelled: 'Liberado' };
const pageSize = 30;
let page = 0;
let busy = false;

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function showLogin() {
  el('session-loading').hidden = true;
  dashboard.hidden = true;
  el('reservations').replaceChildren();
  settingsForm.reset();
  settingsForm.hidden = true;
  campaignSettings = undefined;
  adminView('reservations');
  el('draw-results').replaceChildren();
  el('draw-results').hidden = true;
  el('draw-stats').hidden = true;
  login.hidden = false;
  page = 0;
}

function showDashboard() {
  login.hidden = true;
  el('session-loading').hidden = true;
  dashboard.hidden = false;
}

function makeCard(reservation) {
  const card = element('article', '', 'reservation');
  const person = element('div', '', 'details');
  const phone = element('a', reservation.phone);
  phone.href = `https://wa.me/55${reservation.phone}`;
  phone.target = '_blank';
  phone.rel = 'noopener';
  person.append(element('strong', reservation.buyer_name), phone, element('small', reservation.id));

  const payment = element('div', '', 'details');
  payment.append(
    element('strong', money(reservation.amount_cents)),
    element('span', reservation.numbers.map(numberLabel).join(', ')),
  );

  const status = reservation.effective_status;
  const tracking = element('div', '', 'details');
  tracking.append(
    element('span', statuses[status], `badge ${status}`),
    element('small', `Reserva: ${date(reservation.created_at)}`),
    element('small', `Prazo: ${date(reservation.expires_at)}`),
  );
  const checkout = reservation.payment_method === 'infinitepay';
  if (checkout) tracking.append(element('small', 'Checkout InfinitePay'));
  if (reservation.payment_review) {
    const reasons = {
      amount_mismatch: 'Valor divergente',
      reservation_cancelled: 'Reserva liberada',
      draw_finished: 'Sorteio já realizado',
      reassigned: 'Número atribuído a outra reserva',
    };
    tracking.append(element('small', reasons[reservation.payment_review] ?? 'Confira o pagamento na InfinitePay'));
  }
  if (reservation.paid_at) tracking.append(element('small', `Confirmado: ${date(reservation.paid_at)}`));
  if (reservation.cancelled_at) tracking.append(element('small', `Liberado: ${date(reservation.cancelled_at)}`));

  const actions = element('div', '', 'reservation-actions');
  if (status === 'pending' || status === 'expired') {
    const confirm = element('button', checkout ? 'Confirmar pagamento' : 'Confirmar Pix', 'button primary');
    confirm.type = 'button';
    confirm.addEventListener('click', () => update(reservation, 'confirm'));
    actions.append(confirm);
    if (!checkout && status === 'pending') {
      const cancel = element('button', 'Liberar', 'button subtle');
      cancel.type = 'button';
      cancel.addEventListener('click', () => update(reservation, 'cancel'));
      actions.append(cancel);
    }
  }
  card.append(person, payment, tracking, actions);
  return card;
}

function render(data) {
  el('reservations').replaceChildren(...data.reservations.map(makeCard));
  const total = data.total;
  el('result-count').textContent = total ? `${total} ${total === 1 ? 'reserva' : 'reservas'}` : 'Nenhuma reserva neste filtro.';
  el('pagination').hidden = total <= pageSize;
  el('page-info').textContent = `Página ${page + 1} de ${Math.ceil(total / pageSize)}`;
  el('previous-page').disabled = page === 0;
  el('next-page').disabled = (page + 1) * pageSize >= total;
}

async function load() {
  const status = filter.value;
  let data = await api('list', { query: { status, page } });
  if (page > 0 && !data.reservations.length) {
    page = Math.max(0, Math.ceil(data.total / pageSize) - 1);
    data = await api('list', { query: { status, page } });
  }
  showDashboard();
  render(data);
}

async function run(task) {
  if (busy) return;
  busy = true;
  filter.disabled = true;
  el('refresh').disabled = true;
  el('logout').disabled = true;
  for (const button of el('reservations').querySelectorAll('button')) button.disabled = true;
  try {
    await task();
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      message(el('login-message'), error.message);
    } else if (dashboard.hidden) {
      message(el('session-loading'), error.status ? error.message : 'Falha na conexão. Recarregue a página.');
    } else {
      message(feedback, error.status ? error.message : 'Falha na conexão. Tente novamente.');
    }
  } finally {
    busy = false;
    filter.disabled = false;
    el('refresh').disabled = false;
    el('logout').disabled = false;
    for (const button of el('reservations').querySelectorAll('button')) button.disabled = false;
  }
}

function update(reservation, operation) {
  const confirmation = operation === 'confirm'
    ? `Você conferiu o recebimento de ${money(reservation.amount_cents)} para esta reserva?`
    : 'Liberar os números desta reserva para outras pessoas?';
  if (!window.confirm(confirmation)) return;
  run(async () => {
    message(feedback);
    try {
      await api('update', { body: { id: reservation.id, operation } });
    } catch (error) {
      if (error.status === 409) await load();
      throw error;
    }
    await load();
    message(feedback, operation === 'confirm' ? 'Pagamento confirmado.' : 'Números liberados.');
  });
}

loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = loginForm.querySelector('button');
  submit.disabled = true;
  message(el('login-message'));
  const { email, password } = Object.fromEntries(new FormData(loginForm));
  try {
    await api('login', { body: { email: email.trim(), password } });
    loginForm.reset();
    await run(load);
  } catch (error) {
    message(el('login-message'), error.status ? error.message : 'Falha na conexão. Tente novamente.');
  } finally {
    submit.disabled = false;
  }
});

el('logout').addEventListener('click', () => run(async () => {
  await api('logout', { body: {} });
  message(el('login-message'));
  showLogin();
}));

function reload() {
  run(async () => {
    message(feedback);
    await load();
  });
}

filter.addEventListener('change', () => { page = 0; reload(); });
el('refresh').addEventListener('click', reload);
el('previous-page').addEventListener('click', () => { if (!busy) { page--; reload(); } });
el('next-page').addEventListener('click', () => { if (!busy) { page++; reload(); } });

const settingsForm = el('settings-form');
const fields = settingsForm.elements;
const settingsMessage = el('settings-message');
const settingsReload = el('reload-settings');
const settingsSubmit = settingsForm.querySelector('button[type="submit"]');
let campaignSettings;
let settingsRequest = false;

function adminView(active) {
  for (const view of ['reservations', 'settings', 'draw']) {
    const visible = active === view;
    el(`view-${view}`).setAttribute('aria-pressed', String(visible));
    el(`${view}-panel`).hidden = !visible;
  }
}

function fillSettings(campaign) {
  campaignSettings = campaign;
  settingsForm.reset();
  for (const key of ['title', 'subtitle', 'prize_one', 'prize_two', 'prize_weight', 'organizer', 'draw_label', 'contact_phone', 'pix_key',
    'pix_recipient', 'total_numbers', 'max_per_reservation', 'hold_minutes']) {
    fields.namedItem(key).value = campaign[key] ?? '';
  }
  fields.namedItem('price').value = (campaign.price_cents / 100).toFixed(2);
  fields.namedItem('is_open').checked = campaign.is_open;
  fields.namedItem('total_numbers').readOnly = campaign.total_locked;
  el('total-help').textContent = campaign.total_locked ? 'A campanha já recebeu reservas. O total está fixo.' : '';
  el('settings-image').src = campaign.has_image ? `/api/raffle?action=image&v=${campaign.revision}` : '/assets/bolos-acamps.webp';
  el('reset-photo-label').hidden = !campaign.has_image;
  settingsReload.hidden = true;
  settingsForm.hidden = false;
}

async function loadSettings() {
  if (settingsRequest) return;
  settingsRequest = true;
  settingsForm.hidden = true;
  settingsReload.hidden = true;
  message(settingsMessage, 'Carregando campanha…');
  try {
    fillSettings(await api('config'));
    message(settingsMessage);
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      message(el('login-message'), error.message);
    } else {
      settingsReload.hidden = false;
      message(settingsMessage, error.status ? error.message : 'Falha na conexão. Recarregue os dados.');
    }
  } finally {
    settingsRequest = false;
  }
}

async function encodeImage(file) {
  if (file.size > 12 * 1024 * 1024) throw new Error('Escolha uma foto de até 12 MB.');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('Não foi possível ler a foto. Use um arquivo JPEG, PNG ou WebP.');
  }
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    for (const maxSize of [1100, 820, 600]) {
      const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const encoded = canvas.toDataURL('image/webp', .82);
      if (encoded.startsWith('data:image/webp;base64,') && encoded.length < 399000) return encoded.split(',')[1];
    }
    throw new Error('Não foi possível preparar a foto. Use uma imagem menor ou outro navegador.');
  } finally {
    bitmap.close();
  }
}

settingsForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (settingsRequest || !campaignSettings) return;
  const data = new FormData(settingsForm);
  let contact = data.get('contact_phone').replace(/\D/g, '');
  if (contact.length === 10 || contact.length === 11) contact = `55${contact}`;
  if (contact && !/^55\d{10,11}$/.test(contact)) {
    message(settingsMessage, 'Informe um WhatsApp brasileiro com DDD.');
    return;
  }

  const payload = {
    title: data.get('title'), subtitle: data.get('subtitle'), organizer: data.get('organizer'),
    prize_one: data.get('prize_one'), prize_two: data.get('prize_two'), prize_weight: data.get('prize_weight'),
    draw_label: data.get('draw_label'), contact_phone: contact || null, price_cents: Math.round(Number(data.get('price')) * 100),
    total_numbers: Number(data.get('total_numbers')), max_per_reservation: Number(data.get('max_per_reservation')),
    hold_minutes: Number(data.get('hold_minutes')), pix_key: data.get('pix_key'), pix_recipient: data.get('pix_recipient'),
    is_open: data.has('is_open'), revision: campaignSettings.revision,
  };
  if (payload.max_per_reservation > payload.total_numbers) {
    message(settingsMessage, 'O máximo por reserva deve ser menor ou igual ao total de números.');
    return;
  }

  settingsRequest = true;
  settingsSubmit.disabled = true;
  el('logout').disabled = true;
  message(settingsMessage, 'Salvando campanha…');
  try {
    const image = data.get('image');
    if (image.size) payload.image_webp = await encodeImage(image);
    else if (data.has('reset_photo')) payload.image_webp = null;
    fillSettings(await api('config', { body: payload }));
    message(settingsMessage, 'Alterações publicadas.');
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      message(el('login-message'), error.message);
    } else {
      settingsReload.hidden = !['stale', 'total_locked'].includes(error.code);
      message(settingsMessage, error.message === 'Failed to fetch' ? 'Falha na conexão. Tente novamente.' : error.message);
    }
  } finally {
    settingsRequest = false;
    settingsSubmit.disabled = false;
    el('logout').disabled = false;
  }
});

function changeView(view, loadView) {
  if (busy || settingsRequest || !el(`${view}-panel`).hidden) return;
  adminView(view);
  loadView();
}

el('view-settings').addEventListener('click', () => changeView('settings', loadSettings));
el('view-reservations').addEventListener('click', () => changeView('reservations', reload));
el('view-draw').addEventListener('click', () => changeView('draw', () => refreshDraw()));
settingsReload.addEventListener('click', loadSettings);

function renderDraw(data) {
  const complete = data.winners.length > 0;
  el('draw-paid-count').textContent = data.paid_numbers;
  el('draw-participant-count').textContent = data.participants;
  el('draw-stats').hidden = false;
  const results = el('draw-results');
  results.replaceChildren(...data.winners.map((winner, index) => {
    const item = element('li', '', 'draw-winner');
    item.append(
      element('p', `${index + 1}º prêmio · ${winner.prize}`, 'draw-prize'),
      element('h3', winner.name),
      element('p', `Número ${numberLabel(winner.number)}`, 'draw-number'),
    );
    return item;
  }));
  results.hidden = !complete;
  el('draw-run').hidden = complete;
  el('draw-run').disabled = complete || data.participants < 2;
  if (complete) message(el('draw-message'), `Sorteio realizado em ${date(data.drawn_at)} (horário de Brasília).`);
  else message(el('draw-message'), data.participants < 2 ? 'É preciso ter números pagos de pelo menos dois participantes para sortear.' : '');
}

function refreshDraw(execute = false) {
  run(async () => {
    const button = el('draw-run');
    const refresh = el('draw-refresh');
    button.disabled = true;
    refresh.disabled = true;
    message(el('draw-message'), execute ? 'Sorteando…' : 'Consultando números pagos…');
    try {
      const options = execute ? { body: {} } : undefined;
      renderDraw(await api('draw', options));
    } catch (error) {
      if (error.status === 401) throw error;
      message(el('draw-message'), error.status ? error.message : 'Falha na conexão. Clique em Atualizar para consultar o resultado.');
    } finally {
      refresh.disabled = false;
    }
  });
}

el('draw-refresh').addEventListener('click', () => refreshDraw());
el('draw-run').addEventListener('click', () => {
  if (busy) return;
  if (window.confirm('Realizar agora o sorteio oficial dos dois prêmios? O resultado será salvo.')) refreshDraw(true);
});

const recovery = el('recovery');
const recoveryForm = el('recovery-form');
const passwordPanel = el('password-reset');
const passwordForm = el('password-form');
const passwordLinkInput = passwordForm.elements.namedItem('link');
let recoveryToken;

function showRecovery() {
  el('session-loading').hidden = true;
  login.hidden = true;
  recovery.hidden = false;
  message(el('recovery-message'));
  const email = recoveryForm.elements.namedItem('email');
  email.value = loginForm.elements.namedItem('email').value;
  email.focus();
}

function showPasswordReset(token) {
  recoveryToken = token;
  el('session-loading').hidden = true;
  login.hidden = true;
  recovery.hidden = true;
  passwordPanel.hidden = false;
  el('recovery-link-label').hidden = Boolean(token);
  passwordLinkInput.disabled = Boolean(token);
  passwordLinkInput.required = !token;
  (token ? passwordForm.elements.namedItem('password') : passwordLinkInput).focus();
}

function closeRecovery() {
  recoveryToken = undefined;
  recoveryForm.reset();
  passwordForm.reset();
  message(el('password-message'));
  message(el('login-message'));
  recovery.hidden = true;
  passwordPanel.hidden = true;
  showLogin();
}

el('forgot-password').addEventListener('click', showRecovery);
el('paste-recovery-link').addEventListener('click', () => showPasswordReset());
el('recovery-back').addEventListener('click', closeRecovery);
el('password-back').addEventListener('click', closeRecovery);

recoveryForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = recoveryForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  message(el('recovery-message'));
  try {
    const email = recoveryForm.elements.namedItem('email').value.trim();
    await api('recover', { body: { email } });
    message(el('recovery-message'), 'Se o e-mail estiver cadastrado, você receberá um link. Se ele abrir outra página, volte aqui e escolha “Já tenho um link de recuperação”.');
  } catch (error) {
    message(el('recovery-message'), error.status ? error.message : 'Falha na conexão. Tente novamente.');
  } finally {
    submit.disabled = false;
  }
});

passwordForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = passwordForm.querySelector('button[type="submit"]');
  const { link, password, confirmation } = Object.fromEntries(new FormData(passwordForm));
  if (password !== confirmation) {
    message(el('password-message'), 'As senhas precisam ser iguais.');
    return;
  }

  submit.disabled = true;
  message(el('password-message'));
  try {
    await api('reset-password', { body: { password, link, token: recoveryToken } });
    closeRecovery();
    message(el('login-message'), 'Senha atualizada. Entre com a nova senha.');
  } catch (error) {
    message(el('password-message'), error.status ? error.message : 'Falha na conexão. Tente novamente.');
  } finally {
    submit.disabled = false;
  }
});

const recoveryParams = new URLSearchParams(location.hash.slice(1));
if (recoveryParams.has('access_token') || recoveryParams.has('error_code')) {
  history.replaceState(null, '', location.pathname + location.search);
}
const suppliedToken = recoveryParams.get('access_token');
if (recoveryParams.get('type') === 'recovery' && suppliedToken) {
  showPasswordReset(suppliedToken);
} else if (recoveryParams.has('error_code')) {
  showLogin();
  message(el('login-message'), 'O link de recuperação expirou ou já foi usado. Solicite outro.');
} else {
  run(async () => {
    try {
      await load();
    } catch (error) {
      if (error.status === 401) showLogin();
      else throw error;
    }
  });
}
