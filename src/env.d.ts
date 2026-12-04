/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    user: import("@supabase/supabase-js").User | null;
    isAdmin: boolean;
    /** Barrio que corresponde al dominio del request (multi-barrio). */
    barrio: import("./lib/barrio").Barrio;
  }
}

interface ImportMetaEnv {
  readonly RESEND_API_KEY?: string;
  readonly NOTIFY_FROM?: string;
  readonly ADMIN_NOTIFY_EMAILS?: string;
  readonly ADMIN_NOTIFY_SECRET?: string;
  readonly CRON_SECRET?: string;
}
