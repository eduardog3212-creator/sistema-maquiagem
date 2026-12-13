# Agenda de Maquiagem — Vercel + Neon

Site de agendamento com painel da profissional, editor completo do site e login por perfil.

- **Administrador**: Área da profissional + Editor do site + Usuários.
- **Profissional**: somente a Área da profissional (agenda, clientes, serviços, financeiro…).
- **Clientes**: qualquer pessoa vê o site; ao reservar, precisa criar conta (nome, sobrenome, WhatsApp, e-mail e senha) ou entrar na sua. A conta dá acesso só à página "Minha conta" (`#/conta`) com os próprios agendamentos.
- Modo claro/escuro individual (cada pessoa tem o seu, salvo na conta).
- Tudo salvo no banco **Neon (Postgres)**. Fotos e anexos também ficam no Neon (até 3 MB por arquivo).

## Passo a passo: publicar na Vercel e ligar ao Neon

### 1. Colocar o projeto no GitHub
1. Entre em github.com → **New repository** (ex.: `agenda-maquiagem`, pode ser privado).
2. Descompacte o zip e envie todos os arquivos para o repositório (botão **Add file → Upload files**, ou `git push`).
   Não envie `node_modules` nem `.env`.

### 2. Importar na Vercel
1. Em vercel.com → **Add New… → Project** → escolha o repositório.
2. **Framework Preset: Other**. Não precisa mudar Build/Output.
3. **Ainda não clique em Deploy**; vá para o passo 3 (ou faça o deploy e refaça depois).

### 3. Ligar o Neon (variável DATABASE_URL)
**Opção A — integração (mais fácil):**
1. No projeto da Vercel: aba **Storage → Create Database → Neon** (ou Marketplace → Neon).
2. Conecte ao projeto. A Vercel cria sozinha a variável `DATABASE_URL`.
3. Região recomendada: São Paulo (`sa-east-1`).

**Opção B — manual:**
1. No console do Neon (console.neon.tech) abra o projeto, clique em **Connect**, escolha o banco `agenda`, ative **Pooled connection** e copie a string `postgresql://…`.
2. Na Vercel: **Settings → Environment Variables** → nome `DATABASE_URL`, cole a string, marque Production/Preview/Development.

> Nunca cole essa string em chats, prints ou no GitHub.

### 4. Demais variáveis (Settings → Environment Variables)
| Nome | Valor |
|---|---|
| `ADMIN_EMAIL` | e-mail do administrador principal |
| `ADMIN_PASSWORD` | senha forte (mín. 8 caracteres) |
| `SESSION_SECRET` | texto aleatório longo (opcional, mas recomendado) |

O administrador é criado no primeiro login com esse e-mail/senha. Se esquecer a senha, basta usar os valores dessas variáveis (elas sempre funcionam como recuperação).

### 5. Criar as tabelas no Neon
- Se você usa o banco `agenda` já criado, as tabelas já existem.
- Se for um banco novo/vazio: Neon → **SQL Editor** → cole o conteúdo de `schema.sql` → **Run**. É seguro rodar mais de uma vez.

### 6. Deploy e conferência
1. Clique **Deploy** (ou, se já fez, **Deployments → ⋯ → Redeploy**, pois variáveis novas só valem após novo deploy).
2. Abra `https://SEU-SITE.vercel.app/api/app?r=health` → deve mostrar `"db":true,"tables":true`.
3. Abra `https://SEU-SITE.vercel.app/#/admin`, entre com `ADMIN_EMAIL`/`ADMIN_PASSWORD`.

### 7. Configurar o negócio
1. **Configurações**: nome, @, WhatsApp, PIX.
2. **Serviços** e **Horários**.
3. **Usuários → Novo usuário**: crie a profissional com perfil *Profissional*.
4. **Editor do site**: edite, confira na pré-visualização e clique **Publicar**.
5. Domínio próprio: Vercel → **Settings → Domains**.

## Pagamento no agendamento
- Ao confirmar, a cliente vai para a etapa **Pagamento**: QR Code Pix + código copia e cola (chave e cidade em Configurações) e botão para anexar o comprovante. Só depois do comprovante ela vai para a tela de agendamento concluído; o comprovante aparece para o admin em Agendamentos.
- Em cada serviço (Serviços → editar) há o campo **Link de pagamento com cartão de crédito**: se preenchido (https://), a opção aparece na etapa de pagamento.
- O valor cobrado é o sinal do serviço; sem sinal, o valor total.

## Google Agenda em tempo real (instantâneo e gratuito)
Cada agendamento, confirmação, mudança de horário e cancelamento vai para o seu Google Agenda no mesmo instante, usando uma "conta de serviço" (um robô do Google). Configuração única, ~10 minutos:

1. Acesse **console.cloud.google.com**, entre com o seu Gmail e crie um projeto (ex.: *Agenda Studio*).
2. Menu **APIs e serviços → Biblioteca** → procure **Google Calendar API** → **Ativar**.
3. **APIs e serviços → Credenciais → Criar credenciais → Conta de serviço**. Dê um nome e conclua.
4. Abra a conta de serviço criada → aba **Chaves → Adicionar chave → Criar nova chave → JSON**. Um arquivo `.json` será baixado. **Guarde-o em segredo.**
5. Copie o **e-mail da conta de serviço** (termina em `iam.gserviceaccount.com`).
6. No **Google Agenda** (agenda.google.com, no computador): ao lado da agenda desejada → **Configurações e compartilhamento** → **Compartilhar com pessoas** → adicione o e-mail do passo 5 com a permissão **Fazer alterações em eventos**. Em **Integrar agenda**, copie o **ID da agenda** (normalmente é o seu Gmail).
7. Na **Vercel → Settings → Environment Variables**, crie:
   - `GOOGLE_SERVICE_ACCOUNT_JSON` = o conteúdo inteiro do arquivo .json (pode colar com as quebras de linha).
   - `GOOGLE_CALENDAR_ID` = o ID do passo 6.
8. Faça **Redeploy**. Em *Configurações → Google Agenda — tempo real* deve aparecer **● Ativa**. Clique em **Sincronizar todos os agendamentos agora** para enviar os que já existem.

Observações: use **ou** o tempo real **ou** o link de assinatura (os dois juntos duplicam eventos). Se o envio ao Google falhar, o agendamento continua sendo salvo normalmente e o erro aparece no painel.

## Google Agenda (link de assinatura)
- **Profissional/admin:** em *Configurações → Google Agenda* há um link privado de assinatura. Clique em **Adicionar ao Google Agenda** (ou cole o link em Google Agenda → Outras agendas → *Do URL*). Todos os agendamentos pendentes e confirmados aparecem lá. O Google atualiza esse tipo de link a cada poucas horas. O admin pode **Gerar novo link** (o antigo para de funcionar).
- **Cliente:** botão opcional **Adicionar ao Google Agenda** na tela de agendamento concluído e em *Minha conta* (e download .ics para Apple/Outlook).
- Arquivo novo: `api/cal.js` (precisa subir junto com `lib/server.js` e `index.html`). Não precisa mexer no banco.

## Cancelamento pela cliente
- Em **Minha conta** (`#/conta`), cada horário futuro tem o botão **Cancelar**. O horário é liberado e o status vira *Cancelado* (o admin vê em Agendamentos, com a observação interna).
- Faltando **24h ou mais**: a próxima tela abre o WhatsApp do studio (Configurações) com a mensagem pronta **solicitando o reembolso** do sinal.
- Faltando **menos de 24h**: a cliente vê um alerta de que o sinal não é reembolsável e a mensagem de WhatsApp é só de aviso de cancelamento, sem pedir reembolso. A regra das 24h é conferida no servidor.

## Contas de clientes
- As colunas novas (telefone da conta e vínculo do agendamento) são criadas automaticamente no primeiro acesso após o deploy. Não precisa rodar nada no Neon (rodar o `schema.sql` atualizado também é seguro).
- Não há envio de e-mail: o e-mail serve como login e contato. Se uma cliente esquecer a senha, o administrador define outra em **Usuários** (clientes aparecem no fim da lista).
- Para atualizar um site já publicado, substitua no GitHub os arquivos `index.html`, `lib/server.js` e `schema.sql` e aguarde o deploy automático.

## Problemas comuns
| Sintoma | Solução |
|---|---|
| Tela “Banco de dados não configurado” | `DATABASE_URL` ausente/errada; corrija e faça Redeploy |
| `tables:false` no health | rode o `schema.sql` no SQL Editor do Neon |
| “Nenhum administrador configurado” | defina `ADMIN_EMAIL` e `ADMIN_PASSWORD` e faça Redeploy |
| 429 no login | muitas tentativas erradas; aguarde 15 minutos |

## Estrutura
- `index.html` — site + painel + editor (arquivo único)
- `api/app.js`, `api/file.js`, `lib/server.js` — funções serverless
- `schema.sql` — tabelas do Neon
- Abrir o `index.html` direto no computador roda em **modo demonstração** (dados só no navegador; logins `admin@demo.com / admin123` e `pro@demo.com / pro123`).
