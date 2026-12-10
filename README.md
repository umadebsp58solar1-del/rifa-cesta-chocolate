# Rifa editável na Vercel

A página pública exibe o prêmio e os números livres, reservados e pagos. Em `/admin`, a organização pode editar título, descrição, data do sorteio, foto, WhatsApp, preço, quantidade de números, limite e prazo da reserva, dados do Pix e situação da campanha. Salvar publica as alterações no mesmo endereço. O painel também permite consultar e liberar reservas e confirmar pagamentos após conferir o extrato.

## Estrutura

| Serviço | Uso |
| --- | --- |
| GitHub | Repositório do código, que pode ser privado |
| Vercel | Site público e API de reservas e administração |
| Supabase | Banco de dados e autenticação do administrador |

## Configure uma vez

1. Crie um projeto dedicado no Supabase. No **SQL Editor**, execute `supabase/schema.sql`. O modelo começa com as reservas fechadas. Se você já usava a versão anterior, rode o mesmo arquivo atualizado para adicionar os campos e cadastrar o Pix no painel. As reservas existentes são preservadas.
2. Em **Authentication → Users**, crie e confirme o usuário administrador com seu e-mail e uma senha exclusiva. Copie o **User UID**. Mantenha o provedor de e-mail ativo. Desative o cadastro público se o projeto for exclusivo da rifa.
3. Em **Project Settings → API Keys**, copie a chave **Publishable** e crie uma chave **Secret** exclusiva para a Vercel. As chaves legadas `anon` e `service_role` também funcionam nos respectivos campos. Copie a URL HTTPS do projeto no painel **Connect** ou em **Data API**.
4. Suba a pasta extraída `rifa` para um repositório GitHub. A raiz do repositório deve conter `vercel.json`, `api`, `public` e `supabase`.
5. Na Vercel, selecione **Add New → Project** e importe o repositório pela integração do GitHub. Use **Other** como preset e mantenha a configuração do repositório. Configure as variáveis abaixo no ambiente **Production** antes do primeiro deploy.

| Variável | Valor |
| --- | --- |
| `SUPABASE_URL` | URL HTTPS do projeto Supabase, sem barra final |
| `SUPABASE_PUBLISHABLE_KEY` | Chave Publishable ou chave legada anon |
| `SUPABASE_SECRET_KEY` | Chave Secret ou chave legada service_role. Se ela já estiver cadastrada como `RIFA_KEY`, esse nome também funciona. |
| `ADMIN_USER_ID` | Identificador do administrador principal no Supabase |
| `ADMIN_USER_IDS` | Opcional. Identificadores dos administradores adicionais, separados por vírgulas |

Guarde as chaves de ambiente na Vercel, fora do Git. O projeto usa Node.js 24.

## Coloque a campanha no ar

1. Confira se o endereço de produção, como `https://sua-rifa.vercel.app`, abre numa janela anônima. Se a Vercel exigir login, ajuste **Settings → Deployment Protection** para deixar o domínio de produção público.
2. Abra `/admin` e entre com a conta criada no Supabase. Em **Editar campanha**, informe os dados do prêmio, o sorteio, o Pix e o prazo. Para abrir as reservas, marque **Aceitar novas reservas** e clique em **Salvar alterações**.
3. Confira o resultado na página inicial e compartilhe seu endereço. Para parar de receber reservas, desmarque a opção e salve. As reservas existentes continuam no painel.

O total de números fica fixo após a primeira reserva da campanha. Alterações de preço, prazo e Pix valem para novas reservas. No Pix direto, a confirmação é manual. Se o prazo expirar, o painel ainda permite confirmar um Pix direto recebido se os números continuarem disponíveis. Se algum número já tiver sido atribuído, trate o caso com o participante.

## Ative a conciliação com a InfinitePay

Na conta InfinitePay, habilite **Checkout Integrado** e gere uma chave para a API do checkout. Configure na Vercel, em **Production**:

- `INFINITEPAY_HANDLE` com a InfiniteTag da conta, sem o `$`.
- `INFINITEPAY_API_KEY` como variável do tipo Secret. Essa chave permite que a cobrança expire junto com a reserva. Se a chave já estiver salva como `Rifa_bolo`, esse nome também funciona.
- `INFINITEPAY_SITE_URL` com a origem HTTPS pública da campanha.

Para usar checkout nas novas reservas, configure também `INFINITEPAY_NEW_RESERVATIONS=true` em **Production** e faça um novo deploy. Cada nova reserva gera um link de pagamento com valor, prazo e um único pagamento por link. Sem essa opção, as novas reservas usam Pix direto, e cobranças da InfinitePay já emitidas ainda podem ser conciliadas. O painel permite confirmar manualmente reservas pendentes de ambos os tipos. A InfinitePay oferece Pix e cartão. O site confere cada notificação na API da InfinitePay antes de confirmar a reserva. Reservas de Pix direto continuam no fluxo manual. A lista **Pagamentos em revisão** destaca divergências ou números já atribuídos a outra reserva. Trate esses casos na conta InfinitePay e com o participante.

## Realize o sorteio

No painel, abra **Sorteador** para conferir quantos números pagos e participantes estão habilitados. Clique em **Sortear dois ganhadores** e confirme. Cada número pago concorre. Para o segundo prêmio, o sorteador exclui os números vinculados ao WhatsApp do primeiro ganhador. O resultado fica salvo no painel com o prêmio, o número, o nome e a data.

## Adicione outro administrador

Em **Authentication → Users** no Supabase, crie e confirme o novo usuário e copie seu **User UID**. Na Vercel, adicione o UID à variável de produção `ADMIN_USER_IDS`. Separe os UIDs por vírgula se houver várias contas adicionais. Quem estiver em `ADMIN_USER_ID` ou `ADMIN_USER_IDS` tem acesso ao mesmo painel. Faça um novo deploy para aplicar a alteração.

## Recuperação de senha do administrador

No painel, clique em **Esqueci minha senha** para solicitar um e-mail pelo Supabase. Em **Authentication → URL Configuration**, inclua a URL pública do painel (por exemplo, `https://sua-rifa.vercel.app/admin`) em **Redirect URLs** para o link abrir diretamente a tela de redefinição. Se o link apontar para outro endereço, copie o endereço do botão do e-mail sem abri-lo primeiro e use **Já tenho um link de recuperação** no painel.

A recuperação usa o domínio de produção informado pela Vercel. Se a campanha tiver outro domínio público principal, defina `RAFFLE_SITE_URL` como a origem HTTPS desse domínio nas variáveis de produção.

## Automatize as alterações de código

1. Autorize o Codex a trabalhar no repositório GitHub.
2. Configure `main` como **Production Branch** na integração do GitHub com a Vercel. O Codex pode enviar alterações por pull request. A Vercel cria uma prévia para alterações em outras branches e publica em produção após o merge na branch configurada.
3. Se quiser testar funções de reserva nas prévias da Vercel, configure as variáveis de **Preview** com um projeto Supabase de teste. Assim, reservas de teste ficam separadas dos participantes reais.

As mudanças feitas em **Editar campanha** aparecem diretamente na página. A integração de deploy serve para mudanças de código. Alterações no esquema do banco são aplicadas ao Supabase na implantação inicial ou quando uma atualização do aplicativo exigir.

No Pix direto, a chave e o valor são exibidos após a reserva. A realização do sorteio fica com a organização. Confira as regras aplicáveis a rifas e sorteios pagos antes de abrir a campanha ao público.
