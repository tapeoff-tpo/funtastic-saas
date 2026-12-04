ALTER TABLE public.user_menu_permissions
  ADD COLUMN IF NOT EXISTS new_products_read_only boolean NOT NULL DEFAULT false;
