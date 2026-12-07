DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'user_menu_permissions' AND column_name = 'read_only_menus'
  ) THEN
    ALTER TABLE public.user_menu_permissions
      ADD COLUMN read_only_menus text[] NOT NULL DEFAULT ARRAY[]::text[];

    UPDATE public.user_menu_permissions
    SET allowed_menus = allowed_menus || jsonb_build_array('/purchasing/inbound-board'::text)
    WHERE allowed_menus ? '/purchasing/import-documents'
      AND NOT (allowed_menus ? '/purchasing/inbound-board');
  END IF;
END $$;
