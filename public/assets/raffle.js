import { api, date, el, message, money, numberLabel } from './shared.js';

const form = el('booking-form');
const grid = el('grid');
const receipt = el('receipt');
const notices = el('booking-message');
const randomButtons = [...document.querySelectorAll('[data-random]')];
const selected = new Set();
const checkout = el('sua-reserva');
let checkoutVisible = false;
let campaign;
let submitting = false;
let pendingRequest;
let lastRefresh = 0;
let currentReceipt;
let receiptTimer;

function selectedNumbers() {
  return [...selected].sort((first, second) => first - second);
}

function availableNumbers() {
  return Array.from({ length: campaign.total_numbers }, (_, index) => index + 1)
    .filter(number => !campaign.occupied[number] && !selected.has(number));
}

function renderGrid() {
  if (grid.childElementCount !== campaign.total_numbers) {
    const buttons = document.createDocumentFragment();
    for (let number = 1; number <= campaign.total_numbers; number++) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.number = number;
      button.textContent = numberLabel(number);
      button.className = 'number';
      buttons.append(button);
    }
    grid.replaceChildren(buttons);
  }

  const canSelect = campaign.is_open && !submitting && receipt.hidden;
  for (const button of grid.children) {
    const number = Number(button.dataset.number);
    const status = campaign.occupied[number];
    const chosen = selected.has(number);
    const style = chosen ? 'selected' : status ?? 'free';
    button.disabled = Boolean(status) || !canSelect;
    if (button.dataset.style === style) continue;
    button.dataset.style = style;
    button.setAttribute('aria-pressed', chosen);
    button.setAttribute('aria-label', `Número ${number}${status ? (status === 'paid' ? ', pago' : ', reservado') : ''}`);
  }
}

function renderMobileSelection() {
  el('mobile-reserve').hidden = !campaign?.is_open || !selected.size || !receipt.hidden || checkoutVisible;
  el('mobile-selection').textContent = `${selected.size} ${selected.size === 1 ? 'número' : 'números'}`;
}

new IntersectionObserver(([entry]) => {
  checkoutVisible = entry.isIntersecting;
  renderMobileSelection();
}, { threshold: .15 }).observe(checkout);

function renderSelection() {
  const numbers = selectedNumbers();
  const allowed = campaign.is_open && !submitting && receipt.hidden;
  el('chosen-summary').textContent = numbers.length
    ? `${numbers.length === 1 ? 'Número' : 'Números'} ${numbers.map(numberLabel).join(', ')}`
    : 'Nenhum número selecionado.';
  el('total-price').textContent = money(numbers.length * campaign.price_cents);
  el('reserve').disabled = !allowed || !numbers.length;
  el('clear').disabled = !allowed || !numbers.length;
  const canAdd = allowed && numbers.length < campaign.max_per_reservation && availableNumbers().length > 0;
  renderGrid();
  renderMobileSelection();
  for (const button of randomButtons) button.disabled = !canAdd;
}

function renderCampaign() {
  const title = el('campaign-title');
  if (title.textContent !== campaign.title) {
    const prefix = 'Sorteio em prol do ';
    if (campaign.title.startsWith(prefix)) {
      const lead = document.createElement('span');
      lead.className = 'title-lead';
      lead.textContent = prefix;
      const emphasis = document.createElement('strong');
      const name = campaign.title.slice(prefix.length);
      const suffix = 'UMA.58 SEDE';
      if (name.endsWith(suffix)) {
        const group = document.createElement('span');
        group.className = 'campaign-group';
        group.textContent = suffix;
        emphasis.append(name.slice(0, -suffix.length), group);
      } else emphasis.textContent = name;
      title.replaceChildren(lead, emphasis);
    } else title.textContent = campaign.title;
  }

  const image = el('campaign-image');
  const source = campaign.has_image ? `/api/raffle?action=image&v=${campaign.revision}` : '/assets/bolos-acamps.webp';
  if (image.getAttribute('src') !== source) image.src = source;
  image.alt = campaign.has_image ? `Foto dos prêmios de ${campaign.title}` : 'Bolo branco de leite Ninho com morangos e bolo Matilda de chocolate';
  el('illustrative-note').hidden = campaign.has_image;
  document.title = campaign.title;
  el('subtitle').textContent = campaign.subtitle;
  message(el('draw-label'), `Sorteio · ${campaign.draw_label}`);
  el('unit-price').textContent = money(campaign.price_cents);
  el('hero-price').hidden = false;
  el('how-payment-title').textContent = campaign.payment_checkout ? 'Pague na InfinitePay' : 'Pague por Pix';
  el('how-payment-text').textContent = campaign.payment_checkout
    ? 'Ao reservar, abra a cobrança para pagar por Pix ou cartão.'
    : 'Ao reservar, você recebe a chave Pix, o valor e o prazo para pagar.';
  el('how-confirmation').textContent = campaign.payment_checkout
    ? 'Quando a InfinitePay confirma o pagamento, seus números aparecem como pagos na grade.'
    : 'A organização confere o Pix e marca seus números como pagos na grade.';
  el('checkout-total-label').textContent = campaign.payment_checkout ? 'Total' : 'Total via Pix';
  for (const [id, key] of [['prize-one', 'prize_one'], ['prize-two', 'prize_two']]) {
    if (typeof campaign[key] === 'string') message(el(id), campaign[key]);
  }
  if (typeof campaign.prize_weight === 'string') {
    for (const note of document.querySelectorAll('[data-prize-weight]')) message(note, campaign.prize_weight);
  }
  el('organizer').textContent = campaign.organizer;
  el('contact').hidden = !campaign.contact_phone;
  if (campaign.contact_phone) el('contact').href = `https://wa.me/${campaign.contact_phone}`;

  const used = Object.keys(campaign.occupied).length;
  const remaining = campaign.total_numbers - used;
  el('availability-verb').textContent = remaining === 1 ? 'Falta' : 'Faltam';
  el('availability-number').textContent = remaining;
  el('availability-unit').textContent = remaining === 1 ? 'número' : 'números';
  el('availability-text').textContent = `${used} de ${campaign.total_numbers} números reservados ou pagos`;
  el('availability-bar').max = campaign.total_numbers;
  el('availability-bar').value = used;
  el('availability').hidden = false;
  el('participation').hidden = false;
  form.hidden = !campaign.is_open || !receipt.hidden;
  message(el('load-status'), campaign.is_open ? '' : 'As reservas estão fechadas.');
  renderSelection();
}

async function refresh() {
  const refreshNumber = ++lastRefresh;
  try {
    const data = await api('state');
    if (refreshNumber !== lastRefresh) return;
    campaign = data;
    let removed = false;
    for (const number of selectedNumbers()) {
      if (campaign.occupied[number] || number > campaign.total_numbers) {
        selected.delete(number);
        removed = true;
      }
    }
    renderCampaign();
    if (removed) message(notices, 'Alguns números da sua seleção ficaram indisponíveis. Confira a grade.');
  } catch {
    if (refreshNumber === lastRefresh) message(el('load-status'), 'Não foi possível atualizar a disponibilidade. Tentaremos novamente em instantes.');
  }
}

function addNumber(number) {
  if (selected.size >= campaign.max_per_reservation) {
    message(notices, `Escolha até ${campaign.max_per_reservation} números por reserva.`);
    return;
  }
  selected.add(number);
}

grid.addEventListener('click', event => {
  const number = Number(event.target.closest('button')?.dataset.number);
  if (!number || !campaign?.is_open || submitting || !receipt.hidden) return;
  message(notices);
  if (selected.has(number)) selected.delete(number);
  else addNumber(number);
  renderSelection();
});

el('clear').addEventListener('click', () => {
  message(notices);
  selected.clear();
  renderSelection();
});

for (const button of randomButtons) {
  button.addEventListener('click', () => {
    if (!campaign?.is_open || submitting || !receipt.hidden) return;
    const choices = availableNumbers();
    const count = Math.min(Number(button.dataset.random), choices.length, campaign.max_per_reservation - selected.size);
    message(notices);
    for (let index = 0; index < count; index++) {
      const position = Math.floor(Math.random() * choices.length);
      addNumber(choices.splice(position, 1)[0]);
    }
    renderSelection();
  });
}

function updateReceipt() {
  const expired = currentReceipt.status !== 'paid' && Date.now() >= Date.parse(currentReceipt.expires_at);
  const paid = currentReceipt.status === 'paid';
  const automatic = currentReceipt.payment_method === 'infinitepay';
  el('receipt-heading').textContent = paid ? 'Pagamento confirmado' : expired ? 'Prazo da reserva encerrado' : 'Reserva criada';
  el('receipt-deadline').textContent = paid ? 'A reserva está paga.' :
    expired ? 'Se você já pagou, fale com a organização e informe o código abaixo.' :
      `Pague até ${date(currentReceipt.expires_at)} (horário de Brasília).`;
  el('pix-key').closest('label').hidden = expired || paid || automatic;
  el('copy-pix').hidden = expired || paid || automatic;
  el('checkout-link').hidden = expired || paid || !automatic;
  message(el('pix-recipient'), expired || paid || automatic || !currentReceipt.pix_recipient ? '' : `Recebedor: ${currentReceipt.pix_recipient}`);
  if (expired || paid) {
    clearInterval(receiptTimer);
    message(el('copy-message'));
  }
}

function showReceipt(booking) {
  currentReceipt = booking;
  receipt.hidden = false;
  form.hidden = true;
  el('receipt-amount').textContent = `${booking.numbers.map(numberLabel).join(', ')} · ${money(booking.amount_cents)}`;
  el('pix-key').value = booking.pix_key ?? '';
  const checkoutLink = el('checkout-link');
  if (booking.checkout_url) checkoutLink.href = booking.checkout_url;
  else checkoutLink.removeAttribute('href');
  el('receipt-code').textContent = `Código: ${booking.id}`;
  receiptTimer = setInterval(updateReceipt, 5000);
  updateReceipt();
  receipt.focus();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!campaign?.is_open || submitting || !selected.size) return;
  const data = new FormData(form);
  let phone = data.get('phone').replace(/\D/g, '');
  if (phone.length > 11 && phone.startsWith('55')) phone = phone.slice(2);
  const name = data.get('name').trim();
  if (!/^\d{10,11}$/.test(phone) || name.length < 2) {
    message(notices, 'Informe seu nome e um WhatsApp com DDD.');
    return;
  }

  const details = { name, phone, numbers: selectedNumbers() };
  const signature = JSON.stringify(details);
  if (pendingRequest?.signature !== signature) pendingRequest = { signature, id: crypto.randomUUID() };
  submitting = true;
  lastRefresh++;
  message(notices, 'Registrando sua reserva…');
  renderSelection();
  try {
    const booking = await api('reserve', { body: { ...details, id: pendingRequest.id } });
    pendingRequest = undefined;
    selected.clear();
    form.reset();
    showReceipt(booking);
    await refresh();
  } catch (error) {
    if (error.status && error.status < 500) pendingRequest = undefined;
    if (error.code === 'unavailable' || error.code === 'closed' || error.code === 'expired') await refresh();
    message(notices, error.status ? error.message : 'A conexão falhou. Tente novamente com os mesmos dados para recuperar a reserva.');
  } finally {
    submitting = false;
    renderSelection();
  }
});

el('copy-pix').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(el('pix-key').value);
    message(el('copy-message'), 'Chave Pix copiada.');
  } catch {
    el('pix-key').select();
    message(el('copy-message'), 'Selecione e copie a chave manualmente.');
  }
});

el('new-booking').addEventListener('click', () => {
  clearInterval(receiptTimer);
  currentReceipt = undefined;
  receipt.hidden = true;
  form.hidden = !campaign.is_open;
  message(el('copy-message'));
  message(notices);
  renderSelection();
  el('numbers-title').scrollIntoView();
  grid.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
});

if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const reveal = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('reveal-in');
      reveal.unobserve(entry.target);
    }
  }, { threshold: .19 });
  for (const item of document.querySelectorAll('[data-reveal]')) reveal.observe(item);
}

refresh();
setInterval(() => {
  if (!document.hidden && !submitting && !pendingRequest) refresh();
}, 20000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !submitting && !pendingRequest) refresh();
});


const returnParams = new URLSearchParams(location.search);
const checkoutReturn = Object.fromEntries(['order_nsu', 'transaction_nsu', 'slug'].map(key => [key, returnParams.get(key)]));
if (returnParams.get('checkout') === 'retorno' || Object.values(checkoutReturn).every(Boolean)) {
  const retry = el('payment-return-retry');
  el('payment-return').hidden = false;
  for (const key of ['checkout', 'order_nsu', 'transaction_nsu', 'slug', 'receipt_url', 'capture_method']) returnParams.delete(key);
  const search = returnParams.toString();
  history.replaceState(null, '', location.pathname + (search ? `?${search}` : '') + location.hash);

  const verify = async () => {
    retry.hidden = true;
    const status = el('payment-return-message');
    message(status, 'Consultando o pagamento na InfinitePay…');
    try {
      const payment = await api('verify-payment', { body: checkoutReturn });
      if (payment.status === 'paid') {
        message(status, 'Pagamento confirmado. Seus números estão pagos na grade.');
        await refresh();
      } else if (payment.status === 'review') {
        message(status, 'Pagamento localizado. A organização precisa conferir sua reserva.');
      } else {
        message(status, 'O pagamento ainda está aguardando confirmação da InfinitePay.');
        retry.hidden = false;
      }
    } catch {
      message(status, 'A confirmação ainda não está disponível. Consulte novamente em instantes.');
      retry.hidden = false;
    }
  };
  if (Object.values(checkoutReturn).every(Boolean)) {
    retry.addEventListener('click', verify);
    verify();
  } else message(el('payment-return-message'), 'Se o pagamento foi aprovado, seus números serão atualizados na grade.');
}
