# LendControl no Render (servidor na nuvem)

Para o app Android funcionar fora do "modo teste", com dados no servidor, acessível de qualquer lugar e com HTTPS.

## O que é criado (render.yaml)

| Recurso | Plano | Custo/mês (dez/2026) | Para quê |
|---|---|---|---|
| `lendcontrol` (web, Docker) | starter, 0,5 CPU / 512 MB | US$ 7 | API + app web, HTTPS automático em `https://lendcontrol-xxxx.onrender.com` |
| Disco `lendcontrol-dados` (1 GB em `/data`) | — | US$ 0,25 | fotos, documentos, PDFs, backups em Excel |
| `lendcontrol-db` (PostgreSQL 16) | basic-256mb, 1 GB | ~US$ 6,30 | banco de dados |
| `lendcontrol-fila` (Key Value) | free | US$ 0 | fila de mensagens do WhatsApp |

Total aproximado: **US$ 13,55/mês** (+ impostos do cartão). Região: Virgínia (EUA), a mais próxima do Brasil.

Por que Render (e não Vercel/Supabase): o LendControl é um servidor NestJS que fica ligado (tarefas agendadas de backup às 03:00 e 08:00, fila de mensagens, arquivos em disco). A Vercel roda funções curtas sem disco e sem processos fixos. O Supabase daria só o banco (e o plano grátis pausa após 7 dias sem uso), ainda faltaria onde rodar a API. O Render roda a mesma imagem Docker já testada, com banco, disco e HTTPS num só lugar. O plano grátis do Render não serve: desliga após 15 min sem uso, não tem disco e o banco grátis expira.

## Segurança

- Banco e fila só aceitam conexões da rede interna do Render (`ipAllowList: []`).
- `JWT_SECRET`, `ENCRYPTION_KEY` e `FILE_SIGNING_SECRET` são gerados pelo Render (não ficam no Git).
- **Guarde uma cópia da `ENCRYPTION_KEY`** (Render > lendcontrol > Environment) num lugar seguro: sem ela, os CPFs criptografados de um backup não podem ser lidos.
- O app roda sem privilégios (usuário `node`); o contêiner só usa root no início para ajustar a permissão do disco.
- HTTPS automático; senhas com bcrypt; bloqueio de login após 5 erros.

## Backup

1. **Banco**: o Render guarda recuperação ponto a ponto de 3 dias (plano Hobby) e permite exportar.
2. **Disco**: cópia automática a cada 24 h, guardada por 7 dias.
3. **Backup do app**: Excel toda segunda às 08:00 por e-mail (precisa `SMTP_URL`) e, se configurado, cópia criptografada diária às 03:00 para S3/Cloudflare R2 (Configurações > Backup).

## Logs e alertas

- Logs: Render > lendcontrol > Logs (guardados conforme o plano).
- Saúde: `/api/health` é verificado pelo Render; se falhar, o deploy novo não entra no ar e o Render avisa por e-mail.
- Falhas de backup avisam por e-mail em `ALERT_EMAIL` (precisa `SMTP_URL`).

## Variáveis

| Variável | Origem |
|---|---|
| `DATABASE_URL`, `REDIS_URL` | ligadas automaticamente pelo Blueprint |
| `JWT_SECRET`, `ENCRYPTION_KEY`, `FILE_SIGNING_SECRET` | geradas pelo Render |
| `OWNER_NAME`, `OWNER_EMAIL`, `OWNER_PASSWORD` | você informa; criam o dono no primeiro acesso (troque a senha depois) |
| `SMTP_URL`, `ALERT_EMAIL` | opcionais (e-mail de backup e alertas) |
| `PUBLIC_API_ORIGIN` | automático (`RENDER_EXTERNAL_URL`) |
| `TRUST_PROXY` | opcional; nº de proxies à frente, se o bloqueio de login por IP precisar de ajuste |

## Como publicar

1. No Render: New > Blueprint > escolha o repositório `money_gain` e o branch.
2. Preencha as variáveis pedidas e confirme. O primeiro deploy leva ~10 min.
3. Abra `https://<seu-servico>.onrender.com/api/health` e confira `"status":"ok"`.
4. No celular, na tela de servidor, digite `https://<seu-servico>.onrender.com` (ou use o APK que já vem com o endereço).

Atualizações: cada push no branch faz um novo deploy (o serviço fica fora do ar ~1 min, porque tem disco).
