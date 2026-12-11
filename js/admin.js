import { api, brl, int, esc, $, fmtNum, digitos, dataHoraBR, dataBR, telefoneFmt, linkRifa, aviso } from "/js/app.js";

const app = $("#app");
const STATUS = { rascunho: "Rascunho", ativa: "Ativa", pausada: "Pausada", encerrada: "Encerrada",
  pago: "Pago", pendente: "Aguardando", expirado: "Expirado", cancelado: "Cancelado", pago_sem_numeros: "Pago sem números" };
let editando = null;

// ---------------- login ----------------
function telaLogin(msg = "") {
  $("#nav").innerHTML = "";
  app.innerHTML = `<form class="cartao cartao-corpo login" id="login">
    <h1 style="font-size:1.8rem">Entrar no painel</h1>
    ${msg ? `<p style="color:var(--erro)">${esc(msg)}</p>` : ""}
    <div class="campo"><label for="l-email">E-mail</label><input id="l-email" type="email" autocomplete="username" required></div>
    <div class="campo"><label for="l-senha">Senha</label><input id="l-senha" type="password" autocomplete="current-password" required></div>
    <button class="btn btn-grande btn-verde">Entrar</button></form>`;
  $("#login").onsubmit = async (e) => {
    e.preventDefault();
    const b = e.submitter; b.disabled = true;
    try { await api.entrar($("#l-email").value.trim(), $("#l-senha").value); await iniciar(); }
    catch (err) { aviso(err.message); b.disabled = false; }
  };
}

async function iniciar() {
  const s = await api.sessao();
  if (!s) return telaLogin();
  if (!(await api.isAdmin())) { await api.sair(); return telaLogin("Este usuário não tem acesso ao painel."); }
  $("#nav").innerHTML = `<a href="#" id="sair">Sair</a>`;
  $("#sair").onclick = async (e) => { e.preventDefault(); await api.sair(); telaLogin(); };
  await telaPainel();
}

// ---------------- painel ----------------
async function telaPainel() {
  const rifas = await api.painel();
  const ativas = rifas.filter((r) => r.status === "ativa");
  const soma = (k, lista = rifas) => lista.reduce((a, r) => a + Number(r[k]), 0);
  app.innerHTML = `
    <div class="painel-topo"><h1>Suas rifas</h1><button class="btn" id="nova">+ Nova rifa</button></div>
    <div class="resumo">
      <div class="cartao kpi"><span>Rifas ativas</span><b>${ativas.length}</b></div>
      <div class="cartao kpi"><span>Números vendidos</span><b>${int(soma("vendidos"))}</b></div>
      <div class="cartao kpi"><span>Arrecadado</span><b>${brl(soma("arrecadado"))}</b></div>
      <div class="cartao kpi"><span>Aguardando Pix agora</span><b>${int(soma("reservados"))}</b></div>
    </div>
    <div id="lista">${rifas.length ? rifas.map(linhaRifa).join("") : `<div class="cartao vazio">Nenhuma rifa ainda. Clique em “Nova rifa” para começar.</div>`}</div>`;
  $("#nova").onclick = () => abrirEditor(null);
  app.querySelectorAll("[data-editar]").forEach((b) => (b.onclick = () => abrirEditor(b.dataset.editar)));
  app.querySelectorAll("[data-det]").forEach((b) => (b.onclick = () => abrirDetalhes(rifas.find((r) => r.id === b.dataset.det))));
}

function linhaRifa(r) {
  const pct = Math.min(100, (r.vendidos / r.total_numeros) * 100);
  return `<div class="cartao linha-rifa"><div>
      <h3>${esc(r.titulo)} <span class="etq ${r.status}">${STATUS[r.status]}</span></h3>
      <div class="meta"><span><b>${int(r.vendidos)}</b> / ${int(r.total_numeros)} vendidos</span>
        <span><b>${brl(r.arrecadado)}</b> arrecadado</span><span><b>${int(r.compradores)}</b> compradores</span>
        <span>${brl(r.valor_numero)} por número</span>${Number(r.reservados) ? `<span><b>${int(r.reservados)}</b> aguardando Pix</span>` : ""}</div>
      <div class="progresso"><span style="width:${pct}%"></span></div></div>
    <div class="acoes">
      <button class="btn btn-verde btn-pequeno" data-det="${r.id}">Compradores</button>
      <button class="btn btn-claro btn-pequeno" data-editar="${r.id}">Editar</button>
      <a class="btn btn-claro btn-pequeno" href="${linkRifa(r.slug)}" target="_blank">Ver página</a>
    </div></div>`;
}

// ---------------- editor ----------------
const dlgRifa = $("#dlg-rifa");
document.querySelectorAll("[data-fechar]").forEach((b) => (b.onclick = () => b.closest("dialog").close()));

const slugify = (t) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

function calc() {
  const t = Number($("#f-total").value) || 0, v = Number($("#f-valor").value) || 0, m = Number($("#f-min").value) || 0;
  const z = $("#f-zero").checked, dig = String(Math.max(0, t - (z ? 1 : 0))).length;
  $("#f-calc").innerHTML = `Se vender tudo: <b>${brl(t * v)}</b> · compra mínima de <b>${brl(m * v)}</b> · números de
    <b>${String(z ? 0 : 1).padStart(dig, "0")}</b> a <b>${String(z ? t - 1 : t).padStart(dig, "0")}</b>`;
}
function previa(url) {
  const p = $("#f-previa");
  p.style.backgroundImage = url ? `url('${url.replace(/'/g, "%27")}')` : ""; p.textContent = url ? "" : "Sem imagem";
}
function dicaSlug() {
  const base = location.origin.startsWith("http") ? location.origin : "";
  $("#f-slug-dica").textContent = `Link: ${base}/r/${$("#f-slug").value || "…"}`;
}

["#f-total", "#f-valor", "#f-min", "#f-zero"].forEach((s) => $(s).addEventListener("input", calc));
$("#f-img").addEventListener("input", (e) => previa(e.target.value));
$("#f-titulo").addEventListener("input", (e) => { if (!editando && !$("#f-slug").dataset.manual) { $("#f-slug").value = slugify(e.target.value); dicaSlug(); } });
$("#f-slug").addEventListener("input", (e) => { e.target.dataset.manual = 1; e.target.value = slugify(e.target.value.replace(/-$/, "")) + (e.target.value.endsWith("-") ? "-" : ""); dicaSlug(); });
$("#f-arquivo").addEventListener("change", async (e) => {
  const arq = e.target.files[0]; if (!arq) return;
  if (arq.size > 5 * 1024 * 1024) { aviso("Imagem muito grande (máx. 5 MB)."); e.target.value = ""; return; }
  $("#f-previa").textContent = "Enviando…";
  try { const url = await api.enviarImagem(arq); $("#f-img").value = url; previa(url); aviso("Imagem enviada.", "ok"); }
  catch (err) { aviso(err.message); previa($("#f-img").value); }
});

async function abrirEditor(id) {
  editando = id;
  const r = id ? await api.rifa(id) : { titulo: "", subtitulo: "", slug: "", total_numeros: 1000, valor_numero: 1,
    compra_minima: 1, compra_maxima: 10000, minutos_reserva: 30, comeca_em_zero: true, status: "rascunho",
    data_sorteio: "", autorizacao: "", imagem_url: "", mostrar_ranking: false };
  $("#dlg-rifa-titulo").textContent = id ? "Editar rifa" : "Nova rifa";
  $("#f-titulo").value = r.titulo; $("#f-subtitulo").value = r.subtitulo; $("#f-slug").value = r.slug;
  $("#f-slug").dataset.manual = id ? 1 : "";
  $("#f-total").value = r.total_numeros; $("#f-valor").value = Number(r.valor_numero).toFixed(2);
  $("#f-min").value = r.compra_minima; $("#f-max").value = r.compra_maxima; $("#f-reserva").value = r.minutos_reserva;
  $("#f-zero").checked = r.comeca_em_zero; $("#f-status").value = r.status; $("#f-data").value = r.data_sorteio || "";
  $("#f-aut").value = r.autorizacao || ""; $("#f-img").value = r.imagem_url || ""; $("#f-ranking").checked = r.mostrar_ranking;
  $("#f-arquivo").value = "";
  previa(r.imagem_url); calc(); dicaSlug();
  dlgRifa.showModal();
}

$("#form-rifa").addEventListener("submit", async (e) => {
  e.preventDefault();
  const dados = {
    titulo: $("#f-titulo").value.trim(), subtitulo: $("#f-subtitulo").value.trim(), slug: $("#f-slug").value.replace(/-+$/, ""),
    total_numeros: Math.round(Number($("#f-total").value)), valor_numero: Number(Number($("#f-valor").value).toFixed(2)),
    compra_minima: Math.round(Number($("#f-min").value)), compra_maxima: Math.round(Number($("#f-max").value)),
    minutos_reserva: Math.round(Number($("#f-reserva").value)), comeca_em_zero: $("#f-zero").checked,
    status: $("#f-status").value, data_sorteio: $("#f-data").value || null, autorizacao: $("#f-aut").value.trim() || null,
    imagem_url: $("#f-img").value.trim() || null, mostrar_ranking: $("#f-ranking").checked,
  };
  if (dados.titulo.length < 3) return aviso("Informe o título.");
  if (!dados.slug) return aviso("Informe o endereço da página.");
  if (!(dados.total_numeros >= 10)) return aviso("A rifa precisa ter pelo menos 10 números.");
  if (!(dados.valor_numero >= 0.01)) return aviso("Informe o valor de cada número.");
  if (!(dados.compra_minima >= 1) || dados.compra_maxima < dados.compra_minima) return aviso("Confira a compra mínima e máxima.");
  if (!(dados.minutos_reserva >= 30)) return aviso("A reserva precisa ser de pelo menos 30 minutos (exigência do Pix do Mercado Pago).");
  if (editando) dados.id = editando;
  const b = $("#salvar"); b.disabled = true;
  try { await api.salvarRifa(dados); dlgRifa.close(); aviso("Rifa salva!", "ok"); await telaPainel(); }
  catch (err) { aviso(err.message); }
  finally { b.disabled = false; }
});

// ---------------- detalhes: ranking, pedidos, número ----------------
const dlgDet = $("#dlg-det");
let rifaDet = null;

async function abrirDetalhes(r) {
  rifaDet = r; $("#det-titulo").textContent = r.titulo;
  dlgDet.showModal(); mostrarAba("ranking");
}
dlgDet.querySelectorAll("[data-aba]").forEach((b) => (b.onclick = () => mostrarAba(b.dataset.aba)));

async function mostrarAba(aba) {
  dlgDet.querySelectorAll("[data-aba]").forEach((b) => b.classList.toggle("on", b.dataset.aba === aba));
  const corpo = $("#det-corpo"); corpo.innerHTML = `<div class="carregando">Carregando…</div>`;
  try {
    if (aba === "ranking") {
      const lista = await api.ranking(rifaDet.id);
      corpo.innerHTML = lista.length ? `<div class="tabela"><table>
        <tr><th>#</th><th>Comprador</th><th style="text-align:right">Números</th><th style="text-align:right">Valor</th><th style="text-align:right">Compras</th></tr>
        ${lista.map((c) => `<tr class="${c.posicao == 1 ? "lider" : ""}"><td><span class="pos p${c.posicao}">${c.posicao}º</span></td>
          <td><b>${esc(c.nome)}</b><div class="dica">${telefoneFmt(c.telefone)} · ${esc(c.email)}</div></td>
          <td class="n"><b>${int(c.quantidade)}</b></td><td class="n">${brl(c.valor)}</td><td class="n">${c.compras}</td></tr>`).join("")}
        </table></div>
        <p style="margin-top:14px"><button class="btn btn-claro btn-pequeno" id="csv">Baixar planilha (CSV)</button></p>`
        : `<div class="vazio">Nenhuma compra paga ainda.</div>`;
      if (lista.length) $("#csv").onclick = () => baixarCsv(lista);
    }
    if (aba === "pedidos") await abaPedidos("");
    if (aba === "numero") {
      corpo.innerHTML = `<form id="busca" style="display:flex;gap:10px;align-items:end"><div style="flex:1">
        <label for="b-num">Número sorteado</label><input id="b-num" type="number" min="0" required></div>
        <button class="btn btn-verde">Buscar</button></form><div id="b-res" style="margin-top:16px"></div>`;
      $("#busca").onsubmit = async (e) => {
        e.preventDefault();
        const n = Number($("#b-num").value), d = await api.dono(rifaDet.id, n);
        $("#b-res").innerHTML = d ? `<div class="cartao cartao-corpo">
            <div class="num" style="display:inline-block;margin-bottom:10px">${fmtNum(n, digitos(rifaDet.total_numeros))}</div>
            <h3 style="margin:0">${esc(d.nome)} <span class="etq ${d.status}">${STATUS[d.status]}</span></h3>
            <p style="margin:6px 0 0">${telefoneFmt(d.telefone)} · ${esc(d.email)}<br><span class="dica">${d.pago_em ? "Pago em " + dataHoraBR(d.pago_em) : "Ainda não pago (reserva)"}</span></p></div>`
          : `<div class="vazio" style="padding:20px">O número ${fmtNum(n, digitos(rifaDet.total_numeros))} não foi vendido.</div>`;
      };
    }
    if (aba === "apurar") await abaApurar();
  } catch (err) { corpo.innerHTML = `<div class="vazio">${esc(err.message)}</div>`; }
}

// ---------------- apuração pela Loteria Federal ----------------
async function abaApurar(refazer = false) {
  const corpo = $("#det-corpo");
  const r = await api.rifa(rifaDet.id);
  const dg = digitos(r.total_numeros);
  if (r.resultado_numero != null && !refazer) {
    corpo.innerHTML = `<div class="apuracao"><div class="dica">Resultado publicado em ${dataHoraBR(r.apurado_em)}${r.resultado_extracao ? " · " + esc(r.resultado_extracao) : ""}</div>
      <p style="margin:10px 0"><span class="num">${fmtNum(r.resultado_numero, dg)}</span></p>
      <p class="dica">${esc(r.resultado_regra || "")}</p>
      <p class="dica">Prêmios usados: ${(r.resultado_premios || []).map((p, i) => `${i + 1}º ${esc(p)}`).join(" · ")}</p>
      <div class="acoes" style="justify-content:flex-start;margin-top:12px">
        <button class="btn btn-verde btn-pequeno" id="ver-dono">Ver dados do ganhador</button>
        <button class="btn btn-claro btn-pequeno" id="refazer">Refazer apuração</button></div>
      <div id="dono-res" style="margin-top:12px"></div></div>`;
    $("#refazer").onclick = () => abaApurar(true);
    $("#ver-dono").onclick = async () => {
      const d = await api.dono(r.id, r.resultado_numero);
      $("#dono-res").innerHTML = d ? `<b>${esc(d.nome)}</b><br>${telefoneFmt(d.telefone)} · ${esc(d.email)}` : "Não encontrado.";
    };
    return;
  }
  if (r.status === "ativa") {
    corpo.innerHTML = `<div class="alerta">As vendas desta rifa ainda estão abertas. Para apurar, primeiro pause as vendas: assim ninguém compra depois do resultado da Loteria Federal.</div>
      <button class="btn btn-verde" id="pausar">Pausar vendas agora</button>`;
    $("#pausar").onclick = async () => {
      try { await api.salvarRifa({ id: r.id, status: "pausada" }); aviso("Vendas pausadas.", "ok"); rifaDet.status = "pausada"; abaApurar(); }
      catch (err) { aviso(err.message); }
    };
    return;
  }
  corpo.innerHTML = `<form id="ap-form" novalidate>
      <p class="dica" style="margin-top:0">Digite os 5 primeiros prêmios da Loteria Federal ${r.data_sorteio ? `do dia <b>${dataBR(r.data_sorteio)}</b>` : ""}, exatamente como aparecem no site da Caixa.</p>
      <div class="campo"><label for="ap-ext">Extração (concurso e data)</label><input id="ap-ext" placeholder="Ex.: Concurso 6012 de 13/12/2026" maxlength="80"></div>
      <label>Prêmios</label>
      <div class="premios-in">${[1, 2, 3, 4, 5].map((i) => `<input id="ap-p${i}" inputmode="numeric" maxlength="7" placeholder="${i}º" aria-label="${i}º prêmio">`).join("")}</div>
      <p class="dica">Regra: o número sorteado são os 5 dígitos do prêmio; se passar do total da rifa, desconta-se o total (resto da divisão). Se o número do 1º prêmio não foi vendido, vale o do 2º, depois 3º, 4º e 5º. Se nenhum foi vendido, vale o primeiro número vendido acima do 1º prêmio (ou, se não houver, o primeiro abaixo).</p>
      <button class="btn btn-verde" id="ap-calc">Calcular resultado</button>
    </form><div id="ap-res"></div>`;
  const ler = () => [1, 2, 3, 4, 5].map((i) => $("#ap-p" + i).value.replace(/\D/g, ""));
  $("#ap-form").onsubmit = async (e) => {
    e.preventDefault();
    const premios = ler();
    if (premios.some((p) => !/^\d{5,6}$/.test(p))) return aviso("Preencha os 5 prêmios com 5 dígitos cada.");
    try {
      const x = await api.apurar(r.id, premios, $("#ap-ext").value.trim(), false);
      $("#ap-res").innerHTML = `<div class="apuracao">
        <div class="dica">Prévia: ainda não foi publicado</div>
        <p style="margin:10px 0"><span class="num">${fmtNum(x.numero, dg)}</span></p>
        <h3 style="margin:0">${esc(x.nome)}</h3><p style="margin:4px 0">${telefoneFmt(x.telefone)} · ${esc(x.email)}</p>
        <p class="dica">${esc(x.regra)}</p>
        <button class="btn" id="ap-ok">Confirmar e publicar resultado</button>
        <p class="dica">Ao confirmar, a rifa fica como Encerrada e o número sorteado e o nome abreviado do ganhador aparecem na página pública.</p></div>`;
      $("#ap-ok").onclick = async (ev) => {
        const b = ev.currentTarget;
        if (!b.dataset.ok) { b.dataset.ok = 1; b.textContent = "Clique de novo para confirmar"; return; }
        b.disabled = true;
        try {
          await api.apurar(r.id, premios, $("#ap-ext").value.trim(), true);
          aviso("Resultado publicado!", "ok"); rifaDet.status = "encerrada"; abaApurar(); telaPainel();
        } catch (err) { aviso(err.message); b.disabled = false; }
      };
    } catch (err) { aviso(err.message); }
  };
}

async function abaPedidos(filtro) {
  const corpo = $("#det-corpo");
  const lista = await api.pedidos(rifaDet.id, filtro);
  const f = [["", "Todos"], ["pago", "Pagos"], ["pendente", "Aguardando"], ["pago_sem_numeros", "Pagos sem números"], ["expirado", "Expirados"]];
  corpo.innerHTML = `<div class="filtros">${f.map(([v, t]) => `<button data-f="${v}" class="${v === filtro ? "on" : ""}">${t}</button>`).join("")}</div>
    ${lista.some((p) => p.status === "pago_sem_numeros") ? `<p class="calc" style="color:var(--erro)">Há pagamentos que chegaram depois do prazo, quando os números já tinham acabado. Faça o estorno pelo Mercado Pago.</p>` : ""}
    ${lista.length ? `<div class="tabela"><table><tr><th>Data</th><th>Comprador</th><th style="text-align:right">Qtd</th><th style="text-align:right">Valor</th><th>Situação</th></tr>
    ${lista.map((p) => `<tr><td>${dataHoraBR(p.criado_em)}</td><td><b>${esc(p.nome)}</b><div class="dica">${telefoneFmt(p.telefone)}${p.mp_payment_id ? " · MP " + esc(p.mp_payment_id) : ""}</div>
      ${p.status === "pago" ? `<a href="#" class="dica" data-ver="${p.id}">ver números</a><div data-nums="${p.id}"></div>` : ""}</td>
      <td class="n">${int(p.quantidade)}</td><td class="n">${brl(p.valor_total)}</td><td><span class="etq ${p.status}">${STATUS[p.status]}</span></td></tr>`).join("")}
    </table></div><p class="dica">Mostrando os ${lista.length} mais recentes.</p>` : `<div class="vazio">Nenhum pedido.</div>`}`;
  corpo.querySelectorAll("[data-f]").forEach((b) => (b.onclick = () => abaPedidos(b.dataset.f)));
  corpo.querySelectorAll("[data-ver]").forEach((a) => (a.onclick = async (e) => {
    e.preventDefault(); const nums = await api.numerosPedido(a.dataset.ver);
    corpo.querySelector(`[data-nums="${a.dataset.ver}"]`).innerHTML = `<div class="numeros" style="justify-content:flex-start;max-height:160px">${
      (nums || []).map((n) => `<span class="num">${fmtNum(n, digitos(rifaDet.total_numeros))}</span>`).join("")}</div>`;
    a.remove();
  }));
}

function baixarCsv(lista) {
  const linhas = [["Posição", "Nome", "Telefone", "E-mail", "Números", "Valor", "Compras"],
    ...lista.map((c) => [c.posicao, c.nome, c.telefone, c.email, c.quantidade, Number(c.valor).toFixed(2).replace(".", ","), c.compras])];
  const csv = "﻿" + linhas.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `compradores-${rifaDet.slug}.csv`; a.click();
}

iniciar().catch((e) => { app.innerHTML = `<div class="vazio">Erro ao carregar o painel: ${esc(e.message)}</div>`; });
