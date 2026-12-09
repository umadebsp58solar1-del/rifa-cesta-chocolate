const moneyFormatter = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo',
});
export const money = cents => moneyFormatter.format(cents / 100);
export const date = value => dateFormatter.format(new Date(value));
export const numberLabel = value => String(value).padStart(2, '0');
export const el = id => document.getElementById(id);

export function message(target, value = '') {
  target.textContent = value;
  target.hidden = !value;
}

export async function api(action, options = {}) {
  const query = new URLSearchParams({ action, ...options.query });
  const init = { signal: AbortSignal.timeout(12000) };
  if (options.body) {
    init.method = 'POST';
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(`/api/raffle?${query}`, init);
  const data = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(data.message ?? 'Não foi possível concluir a operação.'), {
      status: response.status,
      code: data.error,
    });
  }
  return data;
}
