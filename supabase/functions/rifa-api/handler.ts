// Lógica da API de pagamentos (Pix via Mercado Pago).
// Rotas:  POST /rifa-api/criar-pedido   -> reserva números e gera o Pix
//         POST /rifa-api/verificar      -> confere no Mercado Pago se o Pix foi pago
//         POST /rifa-api/webhook        -> aviso automático do Mercado Pago

export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }>;

export interface Deps {
  rpc: Rpc;
  mpToken: string;
  webhookSecret?: string;
  webhookUrl: string;
  allowedOrigin?: string;
  fetchFn?: typeof fetch;
}

const MP = "https://api.mercadopago.com";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Data no formato aceito pelo Mercado Pago, no horário de Brasília
export function dataMP(iso: string): string {
  const d = new Date(new Date(iso).getTime() - 3 * 3600 * 1000);
  return d.toISOString().replace("Z", "-03:00");
}

async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Valida o header x-signature do Mercado Pago (ts=...,v1=...)
export async function assinaturaValida(xSignature: string, xRequestId: string, dataId: string, secret: string) {
  const partes = Object.fromEntries(xSignature.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  if (!partes.ts || !partes.v1) return false;
  let manifest = `id:${dataId.toLowerCase()};`;
  if (xRequestId) manifest += `request-id:${xRequestId};`;
  manifest += `ts:${partes.ts};`;
  return (await hmacHex(secret, manifest)) === partes.v1;
}

export function criarHandler(deps: Deps) {
  const f = deps.fetchFn ?? fetch;
  const cors = {
    "Access-Control-Allow-Origin": deps.allowedOrigin || "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  async function buscarPagamento(id: string) {
    const r = await f(`${MP}/v1/payments/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${deps.mpToken}` },
    });
    if (!r.ok) throw new Error(`Mercado Pago respondeu ${r.status} ao consultar pagamento ${id}`);
    return await r.json();
  }

  // Aplica o resultado de um pagamento do MP no banco. Devolve o status do pedido.
  async function aplicarPagamento(pag: any): Promise<string> {
    const pedido = String(pag.external_reference ?? "");
    if (!UUID.test(pedido)) return "ignorado";
    if (pag.status === "approved") {
      const { data, error } = await deps.rpc("confirmar_pagamento", {
        p_pedido: pedido, p_payment_id: String(pag.id), p_valor: pag.transaction_amount,
      });
      if (error) throw new Error(error.message);
      return data as string;
    }
    if (["cancelled", "rejected", "expired"].includes(pag.status)) {
      await deps.rpc("cancelar_pedido", { p_pedido: pedido });
      return "cancelado";
    }
    return "pendente";
  }

  async function criarPedido(req: Request) {
    let b: any;
    try { b = await req.json(); } catch { return json({ erro: "Dados inválidos." }, 400); }
    const nome = String(b.nome ?? "").trim().replace(/\s+/g, " ");
    const telefone = String(b.telefone ?? "").replace(/\D/g, "");
    const email = String(b.email ?? "").trim().toLowerCase();
    const quantidade = Number(b.quantidade);
    const rifaId = String(b.rifa_id ?? "");

    if (!UUID.test(rifaId)) return json({ erro: "Campanha inválida." }, 400);
    if (nome.length < 3 || nome.length > 80 || !nome.includes(" ")) return json({ erro: "Informe seu nome completo." }, 400);
    if (!/^\d{10,11}$/.test(telefone)) return json({ erro: "Telefone inválido. Use DDD + número." }, 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ erro: "E-mail inválido." }, 400);
    if (!Number.isInteger(quantidade) || quantidade < 1) return json({ erro: "Quantidade inválida." }, 400);
    if (!deps.mpToken) return json({ erro: "Os pagamentos ainda não foram configurados. Tente mais tarde." }, 503);

    const { data, error } = await deps.rpc("reservar_numeros", {
      p_rifa_id: rifaId, p_quantidade: quantidade, p_nome: nome, p_telefone: telefone, p_email: email,
    });
    if (error) return json({ erro: error.message }, 400);
    const res = Array.isArray(data) ? data[0] : data;

    const [primeiro, ...resto] = nome.split(" ");
    const r = await f(`${MP}/v1/payments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deps.mpToken}`,
        "Content-Type": "application/json",
        "X-Idempotency-Key": res.pedido_id,
      },
      body: JSON.stringify({
        transaction_amount: Number(res.valor_total),
        description: `${res.titulo} - ${quantidade} número(s)`.slice(0, 250),
        payment_method_id: "pix",
        external_reference: res.pedido_id,
        notification_url: deps.webhookUrl,
        date_of_expiration: dataMP(res.expira_em),
        payer: { email, first_name: primeiro, last_name: resto.join(" ") || primeiro },
      }),
    });

    if (!r.ok) {
      const detalhe = await r.text();
      console.error("Erro Mercado Pago ao criar Pix:", r.status, detalhe);
      await deps.rpc("cancelar_pedido", { p_pedido: res.pedido_id });
      return json({ erro: "Não foi possível gerar o Pix agora. Tente novamente em instantes." }, 502);
    }
    const pag = await r.json();
    const tx = pag?.point_of_interaction?.transaction_data ?? {};
    const reg = await deps.rpc("registrar_pix", {
      p_pedido: res.pedido_id, p_payment_id: String(pag.id),
      p_copia_cola: tx.qr_code ?? null, p_qr_base64: tx.qr_code_base64 ?? null,
    });
    if (reg.error) console.error("Erro ao registrar Pix:", reg.error.message);

    return json({ pedido_id: res.pedido_id });
  }

  async function verificar(req: Request) {
    let b: any;
    try { b = await req.json(); } catch { return json({ erro: "Dados inválidos." }, 400); }
    const pedido = String(b.pedido_id ?? "");
    if (!UUID.test(pedido)) return json({ erro: "Pedido inválido." }, 400);
    const { data, error } = await deps.rpc("pedido_para_verificar", { p_pedido: pedido });
    if (error) return json({ erro: error.message }, 400);
    const p = Array.isArray(data) ? data[0] : data;
    if (!p) return json({ erro: "Pedido não encontrado." }, 404);
    if (p.status !== "pendente" || !p.mp_payment_id) return json({ status: p.status });
    try {
      const pag = await buscarPagamento(p.mp_payment_id);
      return json({ status: await aplicarPagamento(pag) });
    } catch (e) {
      console.error(e);
      return json({ status: "pendente" });
    }
  }

  async function webhook(req: Request) {
    const url = new URL(req.url);
    let body: any = {};
    try { body = await req.json(); } catch { /* alguns avisos vêm sem corpo */ }
    const tipo = body?.type ?? url.searchParams.get("type") ?? url.searchParams.get("topic");
    const dataId = String(url.searchParams.get("data.id") ?? body?.data?.id ?? url.searchParams.get("id") ?? "");
    if (tipo !== "payment" || !/^\d+$/.test(dataId)) return json({ ok: true });

    // Se tiver chave secreta e o aviso vier assinado, a assinatura precisa bater.
    const xSig = req.headers.get("x-signature");
    if (deps.webhookSecret && xSig) {
      const ok = await assinaturaValida(xSig, req.headers.get("x-request-id") ?? "", dataId, deps.webhookSecret);
      if (!ok) return json({ erro: "assinatura inválida" }, 401);
    }
    // De qualquer forma, o pagamento é sempre conferido direto na API do Mercado Pago.
    try {
      const pag = await buscarPagamento(dataId);
      const status = await aplicarPagamento(pag);
      console.log(`Webhook pagamento ${dataId}: ${pag.status} -> pedido ${status}`);
    } catch (e) {
      console.error("Erro no webhook:", e);
      return json({ erro: "falha temporária" }, 500); // MP tenta de novo
    }
    return json({ ok: true });
  }

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return json({ erro: "Método não permitido" }, 405);
    const rota = new URL(req.url).pathname.split("/").filter(Boolean).pop();
    try {
      if (rota === "criar-pedido") return await criarPedido(req);
      if (rota === "verificar") return await verificar(req);
      if (rota === "webhook") return await webhook(req);
      return json({ erro: "Rota não encontrada" }, 404);
    } catch (e) {
      console.error(e);
      return json({ erro: "Erro interno. Tente novamente." }, 500);
    }
  };
}
