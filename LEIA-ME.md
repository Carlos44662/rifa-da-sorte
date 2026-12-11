# Sistema de Rifas — Pix com Mercado Pago

Site de rifas com várias rifas ao mesmo tempo, números aleatórios, pagamento Pix
confirmado automaticamente e painel para editar as rifas e ver quem comprou mais.

## Estrutura

```
index.html          lista de rifas
rifa.html           página da rifa  -> endereço /r/nome-da-rifa
pedido.html         tela do Pix     -> endereço /pedido/código
meus-numeros.html   comprador consulta números pelo WhatsApp
admin.html          painel (só administradores)
config.js           endereço e chave pública do Supabase
css/, js/           visual e funcionamento das páginas
vercel.json         endereços amigáveis (/r/..., /pedido/...)
supabase/           banco e servidor de pagamento (já instalados; a Vercel ignora esta pasta)
```

Projeto Supabase: `rifas` (iqalwjbersgnbajzpfmn) — webhook do Mercado Pago:
`https://iqalwjbersgnbajzpfmn.supabase.co/functions/v1/rifa-api/webhook`

## Como funciona a compra

1. A pessoa escolhe a quantidade, informa nome, WhatsApp e e-mail e clica em **Gerar Pix**.
2. O sistema sorteia números livres e reserva por 30 minutos (mínimo exigido pelo Pix do Mercado Pago).
3. O Mercado Pago gera o QR Code e o copia e cola.
4. Quando o Pix cai, o Mercado Pago avisa o sistema e a tela mostra os números na hora.
   A tela também consulta o Mercado Pago a cada 5 segundos, então a confirmação funciona
   mesmo se o aviso automático atrasar.
5. Se o prazo acabar sem pagamento, os números voltam a ficar livres.
6. Se o Pix for pago depois do prazo, o sistema tenta sortear novos números. Se a rifa já
   estiver esgotada, o pedido fica como **Pago sem números** no painel para você estornar.

## O que você edita no painel (`/admin.html`)

- Título, subtítulo (explicação) e imagem do prêmio
- Quantidade de números (pode aumentar a qualquer momento; só diminui se nenhum número acima do novo limite já foi vendido)
- Valor de cada número (vale para as próximas compras)
- Compra mínima e máxima, tempo de reserva
- Situação: Rascunho (escondida), Ativa, Pausada, Encerrada
- Data do sorteio e número da autorização
- Mostrar ou não o ranking público (nome abreviado)

Em **Compradores** você vê o ranking de quem comprou mais (soma todas as compras do mesmo
WhatsApp), baixa a planilha, lista os pedidos e busca o dono de um número sorteado.

## Sorteio (apuração pela Loteria Federal)

1. No painel, abra **Compradores** da rifa e vá na aba **Apurar sorteio**.
2. Se as vendas ainda estiverem abertas, clique em **Pausar vendas agora**.
3. Digite a extração (concurso e data) e os 5 primeiros prêmios da Loteria Federal.
4. **Calcular resultado** mostra uma prévia com o número e o ganhador; nada é publicado ainda.
5. **Confirmar e publicar resultado** encerra a rifa e mostra na página pública o número sorteado,
   o nome abreviado do ganhador, os prêmios usados e a regra aplicada.

Regra: número = 5 dígitos do prêmio; se passar do total, desconta-se o total (resto da divisão).
Se o número do 1º prêmio não foi vendido, vale o do 2º, depois 3º, 4º e 5º. Se nenhum foi vendido,
vale o primeiro número vendido acima do 1º prêmio (ou, se não houver, o primeiro abaixo).
Confira se é a mesma regra escrita no regulamento autorizado da rifa.

## Privacidade dos números

O público vê apenas a barra de progresso: o banco não entrega o total de números nem quantos
foram vendidos para quem não é administrador.

## Configuração do Mercado Pago

1. Acesse https://www.mercadopago.com.br/developers e crie uma aplicação (Checkout Transparente / Pagamentos online).
2. Em **Credenciais de teste**, copie o **Access Token** (para testar).
   Depois de regularizar, troque pelo Access Token de **produção**.
3. Em **Webhooks > Configurar notificações**:
   - URL: `https://iqalwjbersgnbajzpfmn.supabase.co/functions/v1/rifa-api/webhook`
   - Evento: **Pagamentos**
   - Copie a **assinatura secreta** gerada.
4. Na Supabase, em Edge Functions > Secrets, cadastre:
   - `MP_ACCESS_TOKEN` = Access Token
   - `MP_WEBHOOK_SECRET` = assinatura secreta do webhook
   - `SITE_URL` = endereço do site (ex.: `https://minharifa.vercel.app`), opcional
5. A chave Pix precisa estar cadastrada na conta do Mercado Pago.

## Criar o administrador

1. Supabase > Authentication > Users > **Add user** (e-mail e senha).
2. No SQL Editor:
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'SEU-EMAIL@exemplo.com';
   ```

## Segurança

- O site só usa a chave pública; quem pode ler e alterar cada coisa é decidido pelas regras do banco.
- Ninguém consegue reservar números sem passar pelo servidor de pagamento.
- O pagamento é sempre conferido direto na API do Mercado Pago (valor e situação) antes de confirmar.
- Avisos do Mercado Pago com assinatura inválida são recusados.
- Cada WhatsApp pode ter no máximo 3 Pix pendentes por rifa (evita alguém travar números sem pagar).
- A página "Meus números" mostra apenas os números, nunca nome ou e-mail.
