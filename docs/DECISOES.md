# Decisões e premissas (Fases 1, 2 e 3)

Pontos em que a especificação deixava margem e a escolha feita:

1. **Valores em centavos** no motor e na API (`*Cents`), `Decimal(14,2)` no banco: evita erro de ponto flutuante.
2. **Taxa por período do método**: 10% no MENSAL = 10% ao mês; 5% no SEMANAL = 5% por semana.
3. **Vencimentos mensais ancorados no dia da liberação**: 30/10 → 30/11, 30/12, 30/01, 28/02, 30/03 (limita ao fim do mês).
4. **Principal migra na projeção**: depois de pagar só juros, a próxima parcela passa a ser a "quitação prevista"
   (principal + juros). A timeline sempre mostra quanto custa quitar na próxima data.
5. **Ordem de pagamento**: juros/parcela só na primeira parcela em aberto. Quitação cobre todas as vencidas (com multa)
   e a atual; as demais são canceladas.
6. **Quitação antecipada** cobra os juros do período corrente inteiro (sem pró-rata).
7. **Multa sobre a parcela inteira** (na quitação prevista, sobre principal + juros), conforme a fórmula da especificação;
   no pagamento "só juros" em atraso, a multa incide sobre os juros.
8. **Valor acima do devido** é aceito e lançado como receita de juros (extra); valor abaixo é recusado (use amortização).
9. **Amortização** só sem parcelas vencidas; recalcula os juros das parcelas em aberto (ou refaz a Price no prazo restante).
10. **Score**: base 5 para cliente sem histórico; parcelas vencidas em aberto também penalizam; teto pela taxa de
    pontualidade para que "BOM" signifique constância. A classe **PERDA** fica reservada para o critério de 6 meses
    (180 dias) sem pagamento; score 0-1 sem esse critério aparece como RUIM com score baixo.
11. **Comissão**: % do funcionário sobre juros + multa recebidos. Todo juro recebido vai para "Para repassar p/ dono"
    e a comissão vira "Comissão a pagar" (o dono paga via PAGAMENTO_COMISSAO). Modo não-revolving manda também o principal para o dono.
12. **Aprovação**: o Super Admin pode aprovar o próprio lançamento (é o dono); Admin e operador não.
13. **Comprovante PIX** obrigatório para lançamentos do funcionário; opcional para admin/dono.
14. **Biometria**: no celular a biometria é uma verificação extra antes de enviar a senha; o servidor sempre exige a senha
    (biometria não pode ser verificada pelo servidor).
15. **Arquivos** ficam em disco privado (`STORAGE_DIR`) com URL assinada HMAC de 5 minutos e log de visualização;
    em produção, trocar por S3/R2 com URL pré-assinada.

## Fase 2
16. **Fila**: BullMQ sobre Redis (`REDIS_URL`). Sem Redis, a API processa as mensagens em memória (bom para desenvolvimento,
    sem persistência de fila). O registro de cada mensagem fica sempre no PostgreSQL (`MessageLog`).
17. **Provedor**: Evolution API v2 (`/message/sendText/{instância}`, header `apikey`) ou Meta Cloud API. O modo `LINK`
    não envia nada: gera o link wa.me para o funcionário enviar pelo próprio WhatsApp. Z-API pode entrar como provedor novo no mesmo ponto.
18. **Chaves do provedor** ficam criptografadas (AES-256-GCM) no banco e nunca voltam nas respostas.
19. **Mensagem firme e aviso ao fiador** são manuais (botão gera o wa.me e registra a tentativa de cobrança); as automáticas
    respeitam blacklist e o opt-out do cliente.
20. **Marca d'água** é aplicada na hora de ver (o original fica intacto), com o nome de quem visualizou e a data;
    cada visualização é registrada.
21. **Biometria** segue a decisão 14: o app pede biometria quando disponível e o servidor sempre confere a senha.

## Fase 3
22. **Planilha gerada no servidor** (ExcelJS), não no navegador: o backup automático de segunda 08:00 roda sem ninguém
    com o app aberto, e os dados vêm do banco (não do armazenamento do navegador).
23. **Restauração sem perda**: as 7 abas são para leitura e para tocar o negócio na planilha; a restauração usa uma aba
    oculta `_DADOS` com o banco completo (compactado, com SHA-256). Edições à mão nas abas não são importadas, exceto
    **pagamentos novos na aba 4 sem "ID sistema"**: entram como recibos aguardando aprovação (nada é baixado sem aprovação).
24. Antes de restaurar, o sistema gera sozinho um backup do estado atual ("antes-da-restauracao"). A trilha de auditoria
    atual é mantida. Arquivos (fotos/comprovantes) ficam no disco do servidor e não vão na planilha.
25. A planilha tem **CPF completo** (pedido da spec para tocar o negócio). Por isso o envio por e-mail avisa que contém
    dados pessoais, e há a exportação criptografada `.lcbak` com senha.
26. **E-mail** por SMTP (`SMTP_URL`), configurado no servidor; o e-mail de destino e os adicionais ficam no banco e são
    editados em Configurações > Backup.
27. Status AUTO da planilha segue a fórmula da spec (8+ BOM, 5+ REGULAR, 2+ RUIM, senão PERDA); a coluna Status traz a
    classificação do sistema (PERDA só com 180 dias sem pagar). Cores: verde, amarelo, laranja e preto.

## Fase 4
28. **Offline** cobre as ações de rua do funcionário (recibo, cobrança, cadastro novo, comprovante do cliente). Edição de
    cliente existente e documentos exigem internet. As validações do servidor rodam no envio; o que falhar aparece em
    "Envios pendentes" com o motivo.
29. **Idempotência** por cabeçalho `Idempotency-Key` (por usuário, 7 dias) nas rotas de criação usadas pela fila.
30. A fila offline sobrevive ao logout e é retomada no próximo login do mesmo usuário; o cache de leitura é apagado no logout.
31. Sem service worker: no navegador, recarregar a página sem internet não abre o app (no celular funciona).

## Opções por empréstimo (pedido de 08/11)
32. Cada empréstimo guarda se aceita amortização e se cobra multa diária por atraso; o padrão geral fica em
    Configurações > Empréstimos (só o dono altera). Desligar a multa num empréstimo já liberado (gestor/dono) recalcula
    as parcelas em aberto na hora e fica auditado; a % combinada é guardada para religar depois.
33. Sem multa, o atraso continua contando para o score e para a régua de cobrança; só o valor não aumenta.

## Cobrança especial por atraso longo (pedido de 27/11)
34. Opcional por empréstimo e no padrão geral: a partir de N dias de atraso da parcela (padrão 60 = 2 meses), soma
    **% ao dia sobre a parcela** ou **R$ fixo ao dia**, além da multa diária normal. Conta do dia em que a parcela atinge
    o limite em diante (no 60º dia já soma 1 dia). Vale **por parcela atrasada** ("por cada atraso"): no empréstimo de
    juros com várias parcelas vencidas, cada uma que passou do limite soma a sua.
35. Ao pagar só os juros de uma parcela nessa situação, a cobrança especial entra inteira (no modo R$ fixo) ou sobre os
    juros (no modo %), para não ser contornada.
36. O recebido entra como receita de multa (comissão do funcionário incide igual), mas fica **separado**: campo próprio
    no pagamento, lançamento "cobrança por atraso longo" no caixa e cartões no painel (recebido no mês e acumulado nos
    empréstimos em aberto). A planilha de backup mantém as fórmulas da spec; o valor exato fica na aba oculta `_DADOS`.

## Negociação emergencial e simulação (pedido de 27/11)
37. **Negociação emergencial** (gestor/dono, com senha e motivo): a dívida atual é encerrada como `RENEGOCIADO` e nasce
    um acordo em parcelas iguais, sem juros novos, ligado ao empréstimo original. Simular não grava nada; só o
    "Fechar acordo" grava, e não dá para desfazer (fica na auditoria e avisa o dono).
38. O acordo devolve **primeiro o capital**: principal do acordo = menor entre o valor acordado e o saldo devedor. O que
    passar do saldo vira lucro (juros) nas parcelas. O capital que não volta sai do "emprestado" de quem emprestou e
    entra no caixa como `PERDA_RENEGOCIACAO`. O painel mostra acordos, prejuízo e desconto do mês.
39. O acordo não aceita amortização nem atraso longo; a multa diária é opcional (desligada por padrão). Recibo pendente
    bloqueia a negociação até ser aprovado ou rejeitado.
40. **Simular mudanças** (gestor/dono): testa taxa, multa diária e atraso longo de um empréstimo e mostra o antes e o
    depois sem gravar. "Aplicar de verdade" grava só multa e atraso longo; a taxa de um empréstimo já liberado não muda
    (para mudar condições, use a negociação ou um novo empréstimo).

## Segurança, backup fora do servidor, alertas e offline (pedido de 27/11)
41. **Bloqueio do login**: 5 senhas erradas seguidas bloqueiam a conta por 15 min, dobrando a cada nova série (até 24 h).
    Vale também para a senha pedida em aprovações e troca de senha. O dono é avisado e desbloqueia em Equipe. Além disso,
    um mesmo endereço de rede com 20 erros em 15 min é barrado (429).
42. **Excel por e-mail**: o padrão passa a ser **link seguro** (assinado, 72 h, cada download auditado) em vez da planilha
    anexada. Opções: anexo criptografado `.lcbak` com a senha do arquivo, ou anexo aberto (não recomendado).
43. **Backup na nuvem**: armazenamento compatível com S3 (Amazon S3, Cloudflare R2, Backblaze B2, Wasabi). Google Drive
    exigiria login OAuth da conta Google do dono; o S3/R2 só precisa de chave de acesso e é mais simples de manter.
    Todo dia 03:00 envia o backup completo e as fotos/comprovantes novos, tudo criptografado com a senha do backup na
    nuvem (o provedor não lê os dados). A retenção (apagar cópias antigas) fica na regra de ciclo de vida do bucket.
44. **Alertas**: falhas do backup, do envio para a nuvem, da rotina das 00:00 e do WhatsApp viram notificação e e-mail
    (ALERT_EMAIL + e-mails do backup), no máximo 1 e-mail por tipo a cada 6 h. Um vigia separado (serviço `watchdog`)
    avisa quando o servidor cai e quando volta, porque o próprio app não consegue avisar que caiu.
45. **Offline ampliado**: com internet o app baixa a carteira do usuário (clientes, fichas e empréstimos em aberto) a
    cada 30 min. Sem internet a busca e os filtros funcionam no aparelho, e dá para lançar também **novo empréstimo**:
    as parcelas são calculadas no aparelho com o mesmo motor; a análise de crédito e a checagem de saldo da carteira
    acontecem no servidor quando o envio sobe (se recusar, o item fica com erro em "Envios pendentes").

## Cobrança com um toque (pedido de 28/11)
46. Na ficha do cliente (aba Cobrança) e no empréstimo, cada **modelo pronto** é um botão: um toque abre o WhatsApp do
    cliente com a mensagem preenchida (nome, valor, vencimento, dias de atraso, valor atualizado, total em aberto, PIX).
    A parcela usada é a mais atrasada; sem atraso, a próxima a vencer. No empréstimo, só as parcelas dele.
47. Sete modelos prontos (lembrete, vence hoje, parcela atrasada, pedir retorno, propor acordo, pedir comprovante,
    agradecer), em tom educado: sem ameaças e sem promessas. O dono edita, cria (até 12) ou restaura os prontos em
    Configurações > Templates. Cada toque fica no histórico de cobrança e no histórico de WhatsApp do cliente.
48. Sem internet o toque funciona: a mensagem é montada no aparelho com os dados guardados e o registro sobe depois.

## Diária com margem fixa (pedido de 29/11)
49. Novo tipo **Diária / margem fixa** (`type: FIXED_INSTALLMENT`, `schedule: FLAT`): a margem é sobre o valor emprestado e
    fica fixa, dividida igualmente nas parcelas (capital e lucro repartidos; sobra de centavos na última).
    Ex.: R$ 1.000 com 30% em 10 diárias = 10 × R$ 130 (R$ 100 de capital + R$ 30 de lucro), a 1ª no dia seguinte.
    Vale para qualquer frequência (diária, semanal, quinzenal, mensal).
50. Também dá para lançar **pelo valor da parcela** (`installmentCents`): R$ 1.000 em 4 × R$ 500 grava a margem
    equivalente (100%). As parcelas somadas precisam cobrir o valor emprestado.
51. Domingos e feriados nacionais são **opcionais** (padrão: cobra). Feriados: os fixos nacionais + Carnaval (seg e ter),
    Sexta-feira Santa e Corpus Christi, calculados pela Páscoa. Parcela que cairia num dia pulado vai para o próximo dia útil.
52. Quitação antecipada: por padrão cobra **todas as parcelas restantes** (a margem inteira); dá para trocar para
    "só o capital restante" no empréstimo ou no padrão. Não aceita amortização nem desconto de fidelidade (use a negociação).
53. O dono define o padrão em Configurações > Empréstimos > Modo diária (frequência, margem, nº de parcelas, domingos,
    feriados e quitação); o funcionário pode mudar na hora de criar.

## Parcela fixa acordada (pedido de 09/12)
54. Novo tipo **Parcela fixa acordada** (`type: FIXED_INSTALLMENT`, `schedule: AGREED`): o valor de cada parcela e as
    datas de vencimento são os combinados com o cliente, **sem taxa**. Ex.: empresta R$ 1.000 e recebe 5 × R$ 300
    (total R$ 1.500, lucro R$ 500 = 50%) ou 5 × R$ 350 (total R$ 1.750, lucro R$ 750 = 75%). O lucro % é só informativo
    (guardado em `interestRate`), calculado a partir do valor das parcelas.
55. Datas: o usuário informa o 1º vencimento e o sistema sugere as demais pelo intervalo (diário, semanal, quinzenal,
    mensal); cada data pode ser editada. Regras: uma data por parcela, todas depois do dia do empréstimo e em ordem
    crescente (`dueDates`). Sem `dueDates`, as datas saem pelo intervalo a partir da liberação.
56. Capital e lucro são repartidos igualmente em cada parcela (como na diária); atraso, multa diária, atraso longo,
    cobrança com um toque, negociação emergencial, painel e modo offline tratam como qualquer parcela fixa.
    Quitação antecipada cobra todas as parcelas restantes por padrão; não aceita amortização nem desconto de fidelidade.

## Modo teste no aparelho (pedido de 09/12)
57. Na tela do servidor do app há o botão **Usar só neste celular (modo teste)** (digitar "local" também liga). O
    sistema passa a rodar dentro do app, sem servidor e sem internet: as mesmas rotas da API são respondidas por
    `apps/app/src/local/server.ts`, com o mesmo motor de cálculo (`@lendcontrol/core`), e os dados ficam só no
    aparelho (`lc.local.<tabela>`). Cada alteração é tudo-ou-nada, como uma transação.
58. Na primeira entrada o modo cria o dono de teste (dono@teste.app / 12345678), um funcionário (func@teste.app /
    12345678, com R$ 3.000 de capital) e 4 clientes de exemplo: parcela fixa acordada, parcelas com juros em atraso,
    só juros com recibo aguardando aprovação e diária. O login e uma faixa no topo avisam que os dados ficam só no
    celular; "Apagar dados de teste e recomeçar" zera tudo.
59. Ficam desligados no modo teste (aviso "Disponível só com o servidor"): backup, e-mail, PDF, envio automático de
    WhatsApp, documentos e fotos de comprovante. Para usar com a equipe, troque para o servidor em "Alterar servidor";
    os dados do modo teste não vão junto.
