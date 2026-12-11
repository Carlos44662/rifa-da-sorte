// Funções compartilhadas pelo site e pelo painel
const CFG = window.RIFA_CONFIG;

let _sb = null;
async function sb() {
  if (!_sb) {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    _sb = createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
  }
  return _sb;
}

async function rpc(fn, args = {}) {
  const { data, error } = await (await sb()).rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

async function chamarApi(rota, body) {
  const r = await fetch(`${CFG.SUPABASE_URL}/functions/v1/rifa-api/${rota}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: CFG.SUPABASE_ANON_KEY,
               Authorization: `Bearer ${CFG.SUPABASE_ANON_KEY}` },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.erro || "Não foi possível concluir. Tente novamente.");
  return j;
}

const apiReal = {
  // público
  listarRifas: () => rpc("listar_rifas"),
  obterRifa: async (slug) => (await rpc("obter_rifa", { p_slug: slug }))?.[0] ?? null,
  rankingPublico: (rifaId) => rpc("ranking_publico", { p_rifa: rifaId, p_limite: 5 }),
  criarPedido: (dados) => chamarApi("criar-pedido", dados),
  verificar: (pedidoId) => chamarApi("verificar", { pedido_id: pedidoId }),
  consultarPedido: async (id) => (await rpc("consultar_pedido", { p_pedido: id }))?.[0] ?? null,
  meusNumeros: (tel) => rpc("meus_numeros", { p_telefone: tel }),
  // painel
  async entrar(email, senha) {
    const { error } = await (await sb()).auth.signInWithPassword({ email, password: senha });
    if (error) throw new Error("E-mail ou senha incorretos.");
  },
  async sair() { await (await sb()).auth.signOut(); },
  async sessao() { return (await (await sb()).auth.getSession()).data.session; },
  isAdmin: () => rpc("is_admin"),
  painel: () => rpc("painel_rifas"),
  async rifa(id) {
    const { data, error } = await (await sb()).from("rifas").select("*").eq("id", id).single();
    if (error) throw new Error(error.message); return data;
  },
  async salvarRifa(dados) {
    const c = (await sb()).from("rifas");
    const { data, error } = dados.id
      ? await c.update(dados).eq("id", dados.id).select().single()
      : await c.insert(dados).select().single();
    if (error) throw new Error(traduzErro(error.message)); return data;
  },
  ranking: (rifaId) => rpc("ranking_compradores", { p_rifa: rifaId, p_limite: 100 }),
  async pedidos(rifaId, status) {
    let q = (await sb()).from("pedidos")
      .select("id,nome,telefone,email,quantidade,valor_total,status,criado_em,pago_em,mp_payment_id")
      .eq("rifa_id", rifaId).order("criado_em", { ascending: false }).limit(200);
    if (status) q = q.eq("status", status);
    const { data, error } = await q; if (error) throw new Error(error.message); return data;
  },
  dono: async (rifaId, numero) => (await rpc("dono_do_numero", { p_rifa: rifaId, p_numero: numero }))?.[0] ?? null,
  numerosPedido: (id) => rpc("numeros_do_pedido", { p_pedido: id }),
  apurar: async (rifaId, premios, extracao, confirmar) =>
    (await rpc("apurar_sorteio", { p_rifa: rifaId, p_premios: premios, p_extracao: extracao, p_confirmar: confirmar }))?.[0] ?? null,
  async enviarImagem(arquivo) {
    const ext = (arquivo.name.split(".").pop() || "jpg").toLowerCase();
    const caminho = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const s = (await sb()).storage.from("rifas");
    const { error } = await s.upload(caminho, arquivo, { contentType: arquivo.type });
    if (error) throw new Error("Falha ao enviar a imagem: " + error.message);
    return s.getPublicUrl(caminho).data.publicUrl;
  },
};

function traduzErro(m) {
  if (/rifas_slug_key|duplicate key/.test(m)) return "Já existe uma rifa com esse endereço (link). Escolha outro.";
  if (/rifas_slug_check/.test(m)) return "O endereço só pode ter letras minúsculas, números e hífen.";
  if (/compra_maxima/.test(m)) return "A compra máxima precisa ser maior ou igual à mínima.";
  if (/total_numeros/.test(m)) return "A quantidade de números deve ficar entre 10 e 1.000.000.";
  return m;
}

export const api = window.__RIFA_MOCK__ ?? apiReal;

// ---------- utilidades ----------
export const brl = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const int = (v) => Number(v).toLocaleString("pt-BR");
export const digitos = (total) => String(Math.max(0, total - 1)).length;
export const fmtNum = (n, digs) => String(n).padStart(digs || 1, "0");
export const dataBR = (d) => d ? new Date(d + (String(d).length === 10 ? "T12:00:00" : "")).toLocaleDateString("pt-BR") : "";
export const dataHoraBR = (d) => d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "";
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const $ = (sel, el = document) => el.querySelector(sel);

export function mascaraTelefone(input) {
  input.addEventListener("input", () => {
    const d = input.value.replace(/\D/g, "").slice(0, 11);
    input.value = d.length <= 2 ? d.replace(/^(\d{0,2})/, d ? "($1" : "")
      : d.length <= 6 ? d.replace(/^(\d{2})(\d+)/, "($1) $2")
      : d.length <= 10 ? d.replace(/^(\d{2})(\d{4})(\d+)/, "($1) $2-$3")
      : d.replace(/^(\d{2})(\d{5})(\d+)/, "($1) $2-$3");
  });
}

export function telefoneFmt(t) {
  const d = String(t || "");
  return d.length === 11 ? d.replace(/^(\d{2})(\d{5})(\d{4})$/, "($1) $2-$3") : d.replace(/^(\d{2})(\d{4})(\d{4})$/, "($1) $2-$3");
}

export function slugRifa() {
  const m = location.pathname.match(/\/r\/([a-z0-9-]+)/);
  return m ? m[1] : new URLSearchParams(location.search).get("s");
}
export function idPedido() {
  const m = location.pathname.match(/\/pedido\/([0-9a-f-]{36})/i);
  return m ? m[1] : new URLSearchParams(location.search).get("id");
}
export const linkRifa = (slug) => (location.protocol === "file:" || window.__RIFA_MOCK__) ? `rifa.html?s=${slug}` : `/r/${slug}`;
export const linkPedido = (id) => (location.protocol === "file:" || window.__RIFA_MOCK__) ? `pedido.html?id=${id}` : `/pedido/${id}`;

export function aviso(msg, tipo = "erro") {
  let el = $("#aviso");
  if (!el) { el = document.createElement("div"); el.id = "aviso"; document.body.append(el); }
  el.className = `aviso aviso-${tipo} mostrar`; el.textContent = msg;
  clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("mostrar"), 4500);
}

export function montarCabecalho() {
  document.querySelectorAll("[data-nome-site]").forEach((e) => (e.textContent = CFG.NOME_SITE));
  if (CFG.WHATSAPP_SUPORTE) {
    const r = $("#suporte");
    if (r) r.innerHTML = `Dúvidas? <a href="https://wa.me/${esc(CFG.WHATSAPP_SUPORTE)}" target="_blank" rel="noopener">Fale no WhatsApp</a>`;
  }
}
