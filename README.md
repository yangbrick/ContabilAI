# ContábilAI

Sistema de contabilidade para escritórios contábeis, com assistente de IA embutido (Claude) que trabalha direto no banco de dados.

Cobre, em um só sistema, as rotinas do dia a dia de um escritório: escrita fiscal, contabilidade, conciliação bancária, folha de pagamento, impostos e obrigações. As regras de negócio ficam dentro do PostgreSQL, em funções validadas. A interface, a API e a IA usam exatamente a mesma lógica. A IA consulta com SQL e grava pelas mesmas funções que a tela usa, sem camadas intermediárias.

## O que já faz (fase 1)

| Módulo | Recursos |
|---|---|
| **Contábil** | Plano de contas padrão (≈140 contas, com código reduzido e plano referencial da ECD), lançamentos em partidas dobradas validados no banco, estorno, balancete, razão, DRE, balanço patrimonial, fechamento de período e encerramento do exercício |
| **Escrita fiscal** | Importação em lote de XML de NF-e/NFC-e (entrada ou saída detectada pelo CNPJ), cadastro automático de participantes, itens, duplicatas e contabilização. Notas manuais (NFS-e, serviços tomados) |
| **Apuração** | Simples Nacional (DAS pela alíquota efetiva, Anexos I a V, RBT12), Lucro Presumido e Real: ICMS e IPI não cumulativos com saldo credor, PIS/COFINS cumulativos e não cumulativos, ISS, IRPJ/CSLL trimestral do Presumido. Gera lançamentos e guias |
| **Financeiro** | Parcelas a pagar e a receber, baixa com juros, multa e desconto, contabilizada contra o banco que pagou |
| **Guias** | Guias de impostos e encargos com vencimento, baixa (débito na obrigação, crédito no banco, acréscimos em despesa) |
| **Bancos** | Importação de OFX (SGML e XML, Windows-1252 e UTF-8, sem duplicar), regras de contabilização por descrição, conciliação automática com parcelas, guias e regras |
| **Folha** | Tabelas 2026 de INSS (progressiva até R$ 8.475,55) e IRRF com o redutor da Lei 15.270/2025 (isenção até R$ 5.000), desconto simplificado, FGTS, pró-labore (11%), CPP patronal + RAT + terceiros (desonerado no Simples, exceto Anexo IV), eventos variáveis, contabilização e guias |
| **Obrigações** | Calendário por regime e gerador da ECD (SPED Contábil: blocos 0, I, J e 9) |
| **Assistente IA** | Claude Opus 5.5 com 14 ferramentas: SQL somente leitura, relatórios, lançar, estornar, criar conta, baixar parcela, baixar guia, classificar transação, criar regra de extrato, conciliar, apurar impostos, calcular folha e lançar eventos. Tudo registrado em `ia_acoes` |

## Arquitetura

```
db/migrations/      SQL: tabelas, gatilhos e funções (fn_lancar, fn_balancete, fn_apurar_impostos, fn_calcular_folha, fn_conciliar_extrato...)
server/             Node + TypeScript (Fastify). API REST, leitores de NF-e e OFX, gerador da ECD, assistente de IA
  src/ai/           agente.ts (laço de ferramentas com a API da Anthropic) e ferramentas.ts (o que a IA pode fazer no banco)
  test/             testes de ponta a ponta contra PostgreSQL real
web/                React + Vite. Telas de todos os módulos e o painel do assistente
```

### Como a IA trabalha no banco com segurança

- **Leitura:** SQL livre, mas numa transação `READ ONLY`, com o papel `contabilai_ia_leitura` (só `SELECT`, sem acesso a senhas), um único comando por chamada, tempo limite de 15 s e no máximo 500 linhas.
- **Escrita:** apenas pelas funções do banco, que garantem partidas dobradas, contas analíticas, período aberto e posse dos registros pela empresa da conversa.
- **Rastreabilidade:** cada chamada vai para `ia_acoes` (entrada, saída, erro, duração), e os lançamentos da IA têm `origem = 'ia'`. Todos podem ser estornados.
- O histórico da conversa é guardado completo e só recebe acréscimos (`ia_conversas.mensagens`).
- O modelo padrão é `claude-opus-5-5`, com raciocínio adaptativo. Se o modelo recusar um pedido, a API tenta outro modelo automaticamente (`fallbacks: "default"`). Para trocar de modelo, use `IA_MODELO`.

## Como rodar

Requisitos: Node 22+ e PostgreSQL 16 (ou Docker).

```bash
docker compose up -d                 # sobe o PostgreSQL (ou use um seu)
cp .env.example server/.env          # ajuste DATABASE_URL, JWT_SECRET e ANTHROPIC_API_KEY
npm install
npm run migrate                      # cria as tabelas e funções
npm run demo                         # opcional: empresa de demonstração (login admin@demo.com / demo12345)
npm run build                        # compila a interface
npm start                            # http://localhost:3333
```

Em desenvolvimento, `npm run dev` sobe a API (porta 3333) e a interface com recarga automática (http://localhost:5173).

Para o assistente, defina `ANTHROPIC_API_KEY` em `server/.env`. Na sua própria máquina, você também pode fazer `ant auth login`, que o SDK reconhece sozinho. Se você usa o Claude Code e ele avisar que o seu `/login` está expirando, rode `/login` antes de continuar.

Sem chave configurada, o sistema funciona normalmente e só o assistente fica indisponível.

### Testes

```bash
createdb contabilai_test             # banco descartável: o esquema public é recriado a cada execução
DATABASE_URL_TEST=postgres://usuario:senha@localhost:5432/contabilai_test npm test
```

Os 12 testes cobrem autenticação, plano de contas, validação de lançamentos, importação de NF-e, apuração do Presumido e do Simples, folha 2026, conciliação por OFX, fechamento do balancete e do balanço, período fechado, encerramento, ECD, as travas da consulta SQL da IA e o laço do agente (com a API simulada).

## Limitações conhecidas e próximas fases

- **Fase 2, fiscal:** EFD ICMS/IPI e EFD-Contribuições, substituição tributária e DIFAL por UF, CIAP, importação de NFS-e por município, CT-e, e a reforma tributária (CBS/IBS).
- **Fase 2, folha:** férias, 13º, rescisão, provisões, eSocial e DCTFWeb, holerite em PDF.
- **Fase 2, contábil:** custo de mercadorias por controle de estoque (hoje o CMV deve ser lançado por inventário), centros de custo, consolidação, ECF, depreciação automática, importação de planos e saldos de outros sistemas (inclusive exportações do Domínio).
- **Fase 2, IA:** modo "confirmar antes de gravar" por usuário, leitura de PDFs (guias, extratos e contratos) e rotinas agendadas, como a conciliação diária.
- A ECD gerada segue o leiaute, mas ainda não foi validada no PVA. Valide antes de transmitir.
- Confira as tabelas tributárias (`tabelas_inss`, `tabelas_irrf`, `parametros_folha`, `tabela_simples`) nas publicações oficiais. Elas são dados no banco e podem ser atualizadas sem mexer no código.
- Em produção, use um usuário do banco que não seja superusuário e um `JWT_SECRET` forte.
