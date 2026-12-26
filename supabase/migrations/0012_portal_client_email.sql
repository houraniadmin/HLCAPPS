-- Phase 14: Add client_email column to client_portal_sessions
-- Allows storing and updating the recipient client email address alongside each secure upload link.

ALTER TABLE public.client_portal_sessions
  ADD COLUMN IF NOT EXISTS client_email TEXT;
