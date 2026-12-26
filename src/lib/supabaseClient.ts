import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface PublicAuthConfig {
  ssoRequired: boolean;
  supabaseUrl: string;
  supabaseAnonKey: string;
  hasAnonKey: boolean;
  allowedTenantConfigured: boolean;
  allowedDomainConfigured: boolean;
  allowedDomains: string[];
  azureEnabled: boolean;
  providerChecked: boolean;
  providerDetail?: string;
}

let cachedClient: SupabaseClient | null = null;
let cachedKey = '';

export async function fetchPublicAuthConfig(): Promise<PublicAuthConfig> {
  const res = await fetch('/api/auth/config', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to load authentication configuration (HTTP ${res.status})`);
  }
  return (await res.json()) as PublicAuthConfig;
}

export function getBrowserSupabaseClient(config: PublicAuthConfig): SupabaseClient | null {
  if (!config.supabaseUrl || !config.supabaseAnonKey) return null;
  const sig = `${config.supabaseUrl}:${config.supabaseAnonKey.slice(0, 12)}`;
  if (!cachedClient || cachedKey !== sig) {
    cachedClient = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
    });
    cachedKey = sig;
  }
  return cachedClient;
}
