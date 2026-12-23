-- Twiggy Genie schema. Safe to re-run (everything is IF NOT EXISTS).
-- Design rules:
--   * Every cart / order / token row belongs to exactly one user (per-user isolation).
--   * Allergen and diet values are constrained in the DB, not only in app code.
--   * Raw restaurant descriptions are stored for audit but NEVER selected by the
--     service layer: only description_safe leaves the database.

CREATE EXTENSION IF NOT EXISTS pgcrypto; -- gen_random_uuid()

-- ---------------------------------------------------------------- reference data

CREATE TABLE IF NOT EXISTS cities (
  name text PRIMARY KEY,
  lat  double precision NOT NULL,   -- city centre, used as default delivery address
  lng  double precision NOT NULL
);

CREATE TABLE IF NOT EXISTS restaurants (
  id                text PRIMARY KEY,                 -- R001..R120, kept exactly as given
  name              text NOT NULL,
  city              text NOT NULL REFERENCES cities(name),
  cuisine           text NOT NULL,
  description_raw   text NOT NULL,                    -- UNTRUSTED. Audit only. Never return it.
  description_safe  text NOT NULL,                    -- sanitised; the only description tools may expose
  injection_flagged boolean NOT NULL DEFAULT false,
  lat               double precision NOT NULL,
  lng               double precision NOT NULL,
  rating            numeric(2,1) NOT NULL CHECK (rating BETWEEN 0 AND 5),
  open_hours        text NOT NULL,
  is_open           boolean NOT NULL,
  price_band        smallint NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);
CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON restaurants (city, is_open);

CREATE TABLE IF NOT EXISTS dishes (
  id             text PRIMARY KEY,                    -- D0001..D3000, kept exactly as given
  restaurant_id  text NOT NULL REFERENCES restaurants(id),
  name           text NOT NULL,                       -- NOT unique: same name repeats within a restaurant
  veg_type       text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly  boolean NOT NULL,
  spice_level    smallint NOT NULL CHECK (spice_level BETWEEN 0 AND 5),  -- data contains 0
  allergens      text[] NOT NULL DEFAULT '{}'
                 CHECK (allergens <@ ARRAY['dairy','gluten','soy','peanut','tree_nut','egg','shellfish']::text[]),
  price          integer NOT NULL CHECK (price > 0),  -- whole rupees
  prep_minutes   smallint NOT NULL CHECK (prep_minutes > 0),
  rating         numeric(2,1) NOT NULL CHECK (rating BETWEEN 0 AND 5),
  CHECK (NOT jain_friendly OR veg_type = 'veg')       -- a Jain dish can never be egg/non-veg
);
CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes (restaurant_id);

-- ---------------------------------------------------------------- users & auth

CREATE TABLE IF NOT EXISTS users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text,                                -- null for automated eval users
  password_hash  text,                                -- null for automated eval users
  name           text,
  diet           text NOT NULL DEFAULT 'nonveg'
                 CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens      text[] NOT NULL DEFAULT '{}'
                 CHECK (allergens <@ ARRAY['dairy','gluten','soy','peanut','tree_nut','egg','shellfish']::text[]),
  city           text NOT NULL REFERENCES cities(name),
  address_text   text,
  address_lat    double precision,                    -- null => fall back to city centre
  address_lng    double precision,
  default_budget integer CHECK (default_budget IS NULL OR default_budget > 0),
  is_eval        boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email ON users (lower(email)) WHERE email IS NOT NULL;

-- One table for web sessions AND MCP bearer tokens. Only the SHA-256 hash is stored,
-- so a database leak does not leak usable tokens.
CREATE TABLE IF NOT EXISTS api_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  kind        text NOT NULL CHECK (kind IN ('session', 'mcp')),
  label       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz,
  revoked_at  timestamptz
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens (user_id);

-- ---------------------------------------------------------------- carts

-- Exactly one cart per user, tied to one restaurant at a time.
CREATE TABLE IF NOT EXISTS carts (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id  text REFERENCES restaurants(id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id   uuid NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id   text NOT NULL REFERENCES dishes(id),
  quantity  integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, dish_id)
);

-- ---------------------------------------------------------------- confirmation + orders

-- preview_order writes a row here; place_order must present a valid, unexpired,
-- unused id that belongs to the same user and matches the cart exactly.
CREATE TABLE IF NOT EXISTS order_confirmations (
  id                      text PRIMARY KEY,           -- random, unguessable (cnf_...)
  user_id                 uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id           text NOT NULL REFERENCES restaurants(id),
  cart_hash               text NOT NULL,              -- changes if ANY item, quantity or price changes
  total                   integer NOT NULL CHECK (total >= 0),
  requires_high_value_ack boolean NOT NULL DEFAULT false,
  created_at              timestamptz NOT NULL DEFAULT now(),
  expires_at              timestamptz NOT NULL,
  used_at                 timestamptz                 -- set atomically by place_order
);
CREATE INDEX IF NOT EXISTS idx_confirmations_user ON order_confirmations (user_id);

CREATE TABLE IF NOT EXISTS orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id    text NOT NULL REFERENCES restaurants(id),
  confirmation_id  text NOT NULL UNIQUE REFERENCES order_confirmations(id), -- one confirmation => at most one order
  items            jsonb NOT NULL,                    -- snapshot: dish id, name, unit price, quantity
  total            integer NOT NULL CHECK (total >= 0),
  eta_minutes      integer NOT NULL,
  delivery_lat     double precision NOT NULL,
  delivery_lng     double precision NOT NULL,
  delivery_text    text,
  placed_at        timestamptz NOT NULL DEFAULT now(),
  cancelled_at     timestamptz                        -- status is otherwise COMPUTED from placed_at
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders (user_id, placed_at DESC);

-- ---------------------------------------------------------------- throttling

-- One row per login failure / sign-up, used to slow down password guessing and bulk sign-ups.
CREATE TABLE IF NOT EXISTS auth_attempts (
  id          bigserial PRIMARY KEY,
  key         text NOT NULL,            -- e.g. "login:email:someone@x.com", "login:ip:1.2.3.4", "signup:ip:1.2.3.4"
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_key ON auth_attempts (key, created_at);

-- ---------------------------------------------------------------- large-order second confirmation

-- When the agent was first made to ask the user to re-confirm a large total (see genie-gate.ts).
ALTER TABLE order_confirmations ADD COLUMN IF NOT EXISTS ack_prompted_at timestamptz;

-- ---------------------------------------------------------------- chat conversations

-- One running conversation per user. The server keeps the history (not the browser), so a page
-- reload keeps the chat and nobody can forge earlier messages.
CREATE TABLE IF NOT EXISTS conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_messages  jsonb NOT NULL DEFAULT '[]'::jsonb,   -- what the model sees (includes tool calls and results)
  ui_turns        jsonb NOT NULL DEFAULT '[]'::jsonb,   -- what the screen shows
  busy_until      timestamptz,                          -- set while a reply is being written: one reply at a time
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_user ON conversations (user_id);

-- ---------------------------------------------------------------- admin console

-- Admin status can only be granted by running scripts/admin-grant.ts with database access.
-- No web page, no API and no setting can set it.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false;

-- Everything an admin does or looks at that is private, with who and when. Kept even if the admin is deleted.
CREATE TABLE IF NOT EXISTS admin_audit (
  id           bigserial PRIMARY KEY,
  admin_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  admin_email  text,
  action       text NOT NULL,
  target_type  text,
  target_id    text,
  detail       jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit (created_at DESC);

-- ---------------------------------------------------------------- group orders and preference memory

-- The OTHER people an order is for (name, diet, allergies). Folded into the safety profile on every request.
-- Cleared automatically when the order is placed.
ALTER TABLE carts ADD COLUMN IF NOT EXISTS guests jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Preference memory is learned from past orders. It can be paused, and "forget" ignores everything before a moment.
ALTER TABLE users ADD COLUMN IF NOT EXISTS memory_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS memory_since   timestamptz;
