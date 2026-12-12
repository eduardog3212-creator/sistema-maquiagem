# Agenda de Maquiagem — Vercel + Neon

Site de agendamento com painel da profissional, editor completo do site e login por perfil..

- **Administrador**: Área da profissional + Editor do site + Usuários.
- **Profissional**: somente a Área da profissional (agenda, clientes, serviços, financeiro…).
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
