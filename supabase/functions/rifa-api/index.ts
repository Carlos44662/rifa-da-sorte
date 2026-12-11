import { createClient } from "npm:@supabase/supabase-js@2";
import { criarHandler } from "./handler.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const supabase = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

Deno.serve(criarHandler({
  rpc: (fn, args) => supabase.rpc(fn, args) as any,
  mpToken: Deno.env.get("MP_ACCESS_TOKEN") ?? "",
  webhookSecret: Deno.env.get("MP_WEBHOOK_SECRET") ?? "",
  webhookUrl: `${SUPABASE_URL}/functions/v1/rifa-api/webhook`,
  allowedOrigin: Deno.env.get("SITE_URL") ?? "*",
}));
