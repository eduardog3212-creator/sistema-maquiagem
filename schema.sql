-- =====================================================================
--  Agenda de Maquiagem — schema do banco (Neon / PostgreSQL)
--  Pode ser executado várias vezes (usa IF NOT EXISTS).
-- =====================================================================

-- Usuários do painel (administrador e profissional) --------------------
CREATE TABLE IF NOT EXISTS users (
  id             text PRIMARY KEY,
  name           text        NOT NULL,
  email          text        NOT NULL,
  password_hash  text        NOT NULL,
  role           text        NOT NULL DEFAULT 'professional' CHECK (role IN ('admin','professional','client')),
  theme          text        NOT NULL DEFAULT 'auto'         CHECK (theme IN ('auto','light','dark')),
  active         boolean     NOT NULL DEFAULT true,
  phone          text,
  ddi            text        NOT NULL DEFAULT '55',
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));

-- Configurações (perfil, horários, mensagens, site publicado e rascunho) -
CREATE TABLE IF NOT EXISTS settings (
  key         text PRIMARY KEY,
  value       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Arquivos: fotos e anexos (is_public = visível no site) ---------------
CREATE TABLE IF NOT EXISTS files (
  id          text PRIMARY KEY,
  name        text        NOT NULL,
  mime        text        NOT NULL DEFAULT 'application/octet-stream',
  size        integer     NOT NULL DEFAULT 0,
  data        bytea       NOT NULL,
  is_public   boolean     NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS files_created_idx ON files (created_at);

-- Serviços ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS services (
  id           text PRIMARY KEY,
  name         text           NOT NULL,
  category     text           NOT NULL DEFAULT '',
  price        numeric(10,2)  NOT NULL DEFAULT 0 CHECK (price >= 0),
  deposit      numeric(10,2)  NOT NULL DEFAULT 0 CHECK (deposit >= 0),
  duration     integer        NOT NULL DEFAULT 60 CHECK (duration > 0),
  short        text           NOT NULL DEFAULT '',
  description  text           NOT NULL DEFAULT '',
  includes     jsonb          NOT NULL DEFAULT '[]'::jsonb,
  photos       jsonb          NOT NULL DEFAULT '[]'::jsonb,
  active       boolean        NOT NULL DEFAULT true,
  sort_order   integer        NOT NULL DEFAULT 0,
  card_url     text           NOT NULL DEFAULT '',
  created_at   timestamptz    NOT NULL DEFAULT now(),
  updated_at   timestamptz    NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS services_sort_idx ON services (sort_order);

-- Clientes ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS clients (
  id          text PRIMARY KEY,
  name        text        NOT NULL,
  ddi         text        NOT NULL DEFAULT '55',
  phone       text        NOT NULL DEFAULT '',
  email       text        NOT NULL DEFAULT '',
  birthday    date,
  notes       text        NOT NULL DEFAULT '',
  photo       jsonb,
  files       jsonb       NOT NULL DEFAULT '[]'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clients_phone_idx ON clients (phone);

-- Agendamentos ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS appointments (
  id             text PRIMARY KEY,
  client_id      text REFERENCES clients(id)  ON DELETE SET NULL,
  service_id     text REFERENCES services(id) ON DELETE SET NULL,
  service_name   text           NOT NULL DEFAULT '',
  name           text           NOT NULL,
  ddi            text           NOT NULL DEFAULT '55',
  phone          text           NOT NULL DEFAULT '',
  email          text           NOT NULL DEFAULT '',
  note           text           NOT NULL DEFAULT '',
  internal_note  text           NOT NULL DEFAULT '',
  date           date           NOT NULL,
  start_min      integer        NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  duration       integer        NOT NULL DEFAULT 60 CHECK (duration > 0),
  price          numeric(10,2)  NOT NULL DEFAULT 0,
  deposit        numeric(10,2)  NOT NULL DEFAULT 0,
  deposit_paid   boolean        NOT NULL DEFAULT false,
  status         text           NOT NULL DEFAULT 'pendente'
                 CHECK (status IN ('pendente','confirmado','concluido','cancelado','faltou')),
  source         text           NOT NULL DEFAULT 'manual',
  files          jsonb          NOT NULL DEFAULT '[]'::jsonb,
  public_token   text,
  user_id        text,
  created_at     timestamptz    NOT NULL DEFAULT now(),
  updated_at     timestamptz    NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS appointments_date_idx   ON appointments (date, start_min);
CREATE INDEX IF NOT EXISTS appointments_status_idx ON appointments (status);
CREATE INDEX IF NOT EXISTS appointments_client_idx ON appointments (client_id);

-- Bloqueios de agenda (feriados, férias, compromissos) --------------------
CREATE TABLE IF NOT EXISTS blocks (
  id          text PRIMARY KEY,
  date        date    NOT NULL,
  date_end    date,
  all_day     boolean NOT NULL DEFAULT true,
  start_min   integer NOT NULL DEFAULT 0,
  end_min     integer NOT NULL DEFAULT 1440,
  reason      text    NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS blocks_date_idx ON blocks (date);

-- Portfólio -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gallery (
  id          text PRIMARY KEY,
  file        jsonb       NOT NULL,
  caption     text        NOT NULL DEFAULT '',
  sort_order  integer     NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gallery_sort_idx ON gallery (sort_order);

-- Financeiro (lançamentos manuais) -----------------------------------------
CREATE TABLE IF NOT EXISTS finance_entries (
  id           text PRIMARY KEY,
  type         text          NOT NULL CHECK (type IN ('in','out')),
  description  text          NOT NULL,
  amount       numeric(10,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  date         date          NOT NULL,
  category     text          NOT NULL DEFAULT '',
  files        jsonb         NOT NULL DEFAULT '[]'::jsonb,
  created_at   timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS finance_date_idx ON finance_entries (date);

-- Segurança: tentativas de login e registro de atividade -------------------
CREATE TABLE IF NOT EXISTS login_attempts (
  id          bigserial PRIMARY KEY,
  email       text        NOT NULL,
  ip          text,
  ok          boolean     NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_idx ON login_attempts (lower(email), created_at);

CREATE TABLE IF NOT EXISTS activity_log (
  id          bigserial PRIMARY KEY,
  user_id     text,
  user_name   text,
  action      text        NOT NULL,
  entity      text,
  detail      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activity_log_created_idx ON activity_log (created_at DESC);

-- Contas de clientes (agendamento): adições idempotentes para bancos criados antes desta versão
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ddi text NOT NULL DEFAULT '55';
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS user_id text;
CREATE INDEX IF NOT EXISTS appointments_user_idx ON appointments (user_id);
ALTER TABLE services ADD COLUMN IF NOT EXISTS card_url text NOT NULL DEFAULT '';
