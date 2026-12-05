-- ContábilAI · 003 · Conciliação bancária e folha de pagamento

-- ---------------------------------------------------------------------------
-- Bancos, extratos (OFX) e regras de contabilização
-- ---------------------------------------------------------------------------
CREATE TABLE contas_bancarias (
  id                bigserial PRIMARY KEY,
  empresa_id        bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  banco             text NOT NULL,        -- código FEBRABAN ou nome
  agencia           text,
  conta             text,
  descricao         text NOT NULL,
  conta_contabil_id bigint NOT NULL REFERENCES plano_contas(id),
  UNIQUE (empresa_id, banco, agencia, conta)
);

CREATE TABLE extrato_transacoes (
  id                bigserial PRIMARY KEY,
  conta_bancaria_id bigint NOT NULL REFERENCES contas_bancarias(id) ON DELETE CASCADE,
  fitid             text NOT NULL,
  data              date NOT NULL,
  valor             numeric(15,2) NOT NULL,   -- negativo = saída
  descricao         text NOT NULL,
  documento         text,
  tipo_ofx          text,
  situacao          text NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente','conciliada','ignorada')),
  conciliado_por    text,                      -- regra, parcela, guia, manual, ia
  lancamento_id     bigint REFERENCES lancamentos(id),
  regra_id          bigint,
  importado_em      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conta_bancaria_id, fitid)
);
CREATE INDEX ON extrato_transacoes (conta_bancaria_id, situacao, data);

CREATE TABLE regras_extrato (
  id                bigserial PRIMARY KEY,
  empresa_id        bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  conta_bancaria_id bigint REFERENCES contas_bancarias(id) ON DELETE CASCADE, -- null = todas
  padrao            text NOT NULL,          -- trecho da descrição (sem acento, case-insensitive)
  sentido           text CHECK (sentido IN ('entrada','saida')),  -- null = ambos
  conta_contrapartida_id bigint NOT NULL REFERENCES plano_contas(id),
  historico_codigo  int DEFAULT 135,
  historico         text,
  prioridade        int NOT NULL DEFAULT 100,
  ativa             boolean NOT NULL DEFAULT true
);

CREATE FUNCTION fn_criar_conta_bancaria(p_empresa bigint, p_banco text, p_agencia text, p_conta text, p_descricao text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE cls text; cid bigint; v bigint;
BEGIN
  -- bancos ocupam 1.1.01.003 a 1.1.01.049 (050+ são aplicações)
  SELECT '1.1.01.' || lpad((coalesce(max(split_part(classificacao,'.',4)::int), 2) + 1)::text, 3, '0') INTO cls
    FROM plano_contas WHERE empresa_id = p_empresa AND classificacao ~ '^1\.1\.01\.0[0-4][0-9]$';
  IF cls >= '1.1.01.050' THEN cls := fn_proxima_classificacao(p_empresa, '1.1.01'); END IF;
  cid := fn_add_conta(p_empresa, cls, p_descricao, 'A', 'D', '1.01.01.02.00');
  INSERT INTO contas_bancarias (empresa_id, banco, agencia, conta, descricao, conta_contabil_id)
  VALUES (p_empresa, p_banco, p_agencia, p_conta, p_descricao, cid) RETURNING id INTO v;
  RETURN v;
END $$;

-- Contabiliza uma transação do extrato contra uma conta de contrapartida
CREATE FUNCTION fn_contabilizar_transacao(p_transacao bigint, p_contrapartida text, p_historico text DEFAULT NULL,
  p_origem text DEFAULT 'banco', p_regra bigint DEFAULT NULL, p_usuario bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE t record; cb record; contra bigint; lid bigint; hist text;
BEGIN
  SELECT * INTO t FROM extrato_transacoes WHERE id = p_transacao FOR UPDATE;
  IF t IS NULL THEN RAISE EXCEPTION 'Transação % não existe', p_transacao; END IF;
  IF t.situacao <> 'pendente' THEN RAISE EXCEPTION 'Transação % já está %', p_transacao, t.situacao; END IF;
  SELECT * INTO cb FROM contas_bancarias WHERE id = t.conta_bancaria_id;
  contra := fn_conta(cb.empresa_id, p_contrapartida);
  hist := coalesce(p_historico, (SELECT descricao FROM historicos_padrao WHERE empresa_id IS NULL AND codigo = 135)) || ' - ' || t.descricao;
  lid := fn_lancar(cb.empresa_id, t.data, hist,
           CASE WHEN t.valor > 0 THEN
             jsonb_build_array(jsonb_build_object('conta_id', cb.conta_contabil_id, 'tipo','D','valor', t.valor),
                               jsonb_build_object('conta_id', contra, 'tipo','C','valor', t.valor))
           ELSE
             jsonb_build_array(jsonb_build_object('conta_id', contra, 'tipo','D','valor', -t.valor),
                               jsonb_build_object('conta_id', cb.conta_contabil_id, 'tipo','C','valor', -t.valor))
           END, p_origem, t.id, p_usuario);
  UPDATE extrato_transacoes SET situacao = 'conciliada', lancamento_id = lid, regra_id = p_regra,
         conciliado_por = CASE WHEN p_regra IS NOT NULL THEN 'regra' WHEN p_origem = 'ia' THEN 'ia' ELSE 'manual' END
   WHERE id = t.id;
  RETURN lid;
END $$;

-- Conciliação automática: 1) parcelas em aberto, 2) guias em aberto, 3) regras
CREATE FUNCTION fn_conciliar_extrato(p_conta_bancaria bigint, p_tolerancia_dias int DEFAULT 5, p_usuario bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE cb record; t record; mid bigint; n int; r record; lid bigint;
        q_parc int := 0; q_guia int := 0; q_regra int := 0; q_pend int := 0; cls text;
BEGIN
  SELECT * INTO cb FROM contas_bancarias WHERE id = p_conta_bancaria;
  IF cb IS NULL THEN RAISE EXCEPTION 'Conta bancária % não existe', p_conta_bancaria; END IF;
  cls := (SELECT 'id:' || cb.conta_contabil_id);
  FOR t IN SELECT * FROM extrato_transacoes WHERE conta_bancaria_id = p_conta_bancaria AND situacao = 'pendente' ORDER BY data, id LOOP
    -- 1) parcela com mesmo saldo e vencimento próximo (único candidato)
    SELECT count(*), min(p.id) INTO n, mid FROM parcelas p
     WHERE p.empresa_id = cb.empresa_id AND p.situacao IN ('aberta','parcial')
       AND p.tipo = CASE WHEN t.valor < 0 THEN 'pagar' ELSE 'receber' END
       AND p.valor - p.valor_pago = abs(t.valor)
       AND abs(p.vencimento - t.data) <= p_tolerancia_dias;
    IF n = 1 THEN
      lid := fn_baixar_parcela(mid, t.data, cls, abs(t.valor), 0, 0, 0, p_usuario, t.id);
      UPDATE extrato_transacoes SET situacao = 'conciliada', lancamento_id = lid, conciliado_por = 'parcela' WHERE id = t.id;
      q_parc := q_parc + 1; CONTINUE;
    END IF;
    -- 2) guia de imposto com mesmo valor (pagamentos)
    IF t.valor < 0 THEN
      SELECT count(*), min(g.id) INTO n, mid FROM guias g
       WHERE g.empresa_id = cb.empresa_id AND g.situacao = 'aberta' AND g.valor = -t.valor
         AND abs(g.vencimento - t.data) <= p_tolerancia_dias + 10;
      IF n = 1 THEN
        lid := fn_baixar_guia(mid, t.data, cls, 0, 0, p_usuario, t.id);
        UPDATE extrato_transacoes SET situacao = 'conciliada', lancamento_id = lid, conciliado_por = 'guia' WHERE id = t.id;
        q_guia := q_guia + 1; CONTINUE;
      END IF;
    END IF;
    -- 3) regra de contabilização por descrição
    SELECT * INTO r FROM regras_extrato re
     WHERE re.empresa_id = cb.empresa_id AND re.ativa
       AND (re.conta_bancaria_id IS NULL OR re.conta_bancaria_id = cb.id)
       AND (re.sentido IS NULL OR re.sentido = CASE WHEN t.valor < 0 THEN 'saida' ELSE 'entrada' END)
       AND unaccent(lower(t.descricao)) LIKE '%' || unaccent(lower(re.padrao)) || '%'
     ORDER BY re.prioridade, length(re.padrao) DESC LIMIT 1;
    IF r.id IS NOT NULL THEN
      PERFORM fn_contabilizar_transacao(t.id, 'id:' || r.conta_contrapartida_id, r.historico, 'banco', r.id, p_usuario);
      q_regra := q_regra + 1; CONTINUE;
    END IF;
    q_pend := q_pend + 1;
  END LOOP;
  RETURN jsonb_build_object('parcelas', q_parc, 'guias', q_guia, 'regras', q_regra, 'pendentes', q_pend);
END $$;

-- ---------------------------------------------------------------------------
-- Folha de pagamento
-- ---------------------------------------------------------------------------
CREATE TABLE tabelas_inss (
  vigencia_inicio date NOT NULL,
  faixa           int NOT NULL,
  ate             numeric(15,2) NOT NULL,
  aliquota        numeric(6,4) NOT NULL,
  PRIMARY KEY (vigencia_inicio, faixa)
);
CREATE TABLE tabelas_irrf (
  vigencia_inicio date NOT NULL,
  faixa           int NOT NULL,
  ate             numeric(15,2),            -- null = acima
  aliquota        numeric(6,4) NOT NULL,
  deducao         numeric(15,2) NOT NULL,
  PRIMARY KEY (vigencia_inicio, faixa)
);
CREATE TABLE parametros_folha (
  vigencia_inicio        date PRIMARY KEY,
  salario_minimo         numeric(15,2) NOT NULL,
  deducao_dependente     numeric(15,2) NOT NULL,
  desconto_simplificado  numeric(15,2) NOT NULL,
  -- Redução do IRRF (Lei 15.270/2025): isenção até limite_isencao; redução parcial até limite_reducao
  redutor_limite_isencao numeric(15,2),
  redutor_valor_maximo   numeric(15,2),
  redutor_limite_reducao numeric(15,2),
  redutor_constante      numeric(15,2),
  redutor_fator          numeric(10,6),
  aliquota_fgts          numeric(6,4) NOT NULL DEFAULT 0.08,
  aliquota_inss_patronal numeric(6,4) NOT NULL DEFAULT 0.20,
  aliquota_inss_ci       numeric(6,4) NOT NULL DEFAULT 0.11   -- contribuinte individual (pró-labore)
);

-- Tabelas vigentes em 2026 (conferir sempre com as publicações oficiais)
INSERT INTO tabelas_inss VALUES
  ('2026-01-01',1,1621.00,0.075),('2026-01-01',2,2902.84,0.09),('2026-01-01',3,4354.27,0.12),('2026-01-01',4,8475.55,0.14);
INSERT INTO tabelas_irrf VALUES
  ('2026-01-01',1,2428.80,0,0),('2026-01-01',2,2826.65,0.075,182.16),('2026-01-01',3,3751.05,0.15,394.16),
  ('2026-01-01',4,4664.68,0.225,675.49),('2026-01-01',5,NULL,0.275,908.73);
INSERT INTO parametros_folha (vigencia_inicio, salario_minimo, deducao_dependente, desconto_simplificado,
  redutor_limite_isencao, redutor_valor_maximo, redutor_limite_reducao, redutor_constante, redutor_fator)
VALUES ('2026-01-01', 1621.00, 189.59, 607.20, 5000.00, 312.89, 7350.00, 978.62, 0.133145);

CREATE FUNCTION fn_inss(p_base numeric, p_data date) RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE vig date; r record; ant numeric := 0; total numeric := 0;
BEGIN
  SELECT max(vigencia_inicio) INTO vig FROM tabelas_inss WHERE vigencia_inicio <= p_data;
  IF vig IS NULL THEN RAISE EXCEPTION 'Sem tabela de INSS vigente em %', p_data; END IF;
  FOR r IN SELECT * FROM tabelas_inss WHERE vigencia_inicio = vig ORDER BY faixa LOOP
    EXIT WHEN p_base <= ant;
    total := total + (least(p_base, r.ate) - ant) * r.aliquota;
    ant := r.ate;
  END LOOP;
  RETURN round(total, 2);
END $$;

CREATE FUNCTION fn_teto_inss(p_data date) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT max(ate) FROM tabelas_inss WHERE vigencia_inicio = (SELECT max(vigencia_inicio) FROM tabelas_inss WHERE vigencia_inicio <= p_data)
$$;

-- IRRF mensal: usa a base mais vantajosa (deduções legais x desconto simplificado) e aplica o redutor de 2026
CREATE FUNCTION fn_irrf(p_rendimento numeric, p_inss numeric, p_dependentes int, p_data date, p_outras_deducoes numeric DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE pr record; vig date; base_legal numeric; base_simpl numeric; base numeric; f record;
        imposto numeric := 0; reducao numeric := 0; metodo text;
BEGIN
  SELECT * INTO pr FROM parametros_folha WHERE vigencia_inicio = (SELECT max(vigencia_inicio) FROM parametros_folha WHERE vigencia_inicio <= p_data);
  SELECT max(vigencia_inicio) INTO vig FROM tabelas_irrf WHERE vigencia_inicio <= p_data;
  base_legal := p_rendimento - p_inss - coalesce(p_dependentes,0) * pr.deducao_dependente - coalesce(p_outras_deducoes,0);
  base_simpl := p_rendimento - pr.desconto_simplificado;
  IF base_simpl < base_legal THEN base := base_simpl; metodo := 'simplificado'; ELSE base := base_legal; metodo := 'deducoes_legais'; END IF;
  base := greatest(base, 0);
  SELECT * INTO f FROM tabelas_irrf WHERE vigencia_inicio = vig AND (ate IS NULL OR ate >= base) ORDER BY faixa LIMIT 1;
  imposto := greatest(round(base * f.aliquota - f.deducao, 2), 0);
  IF pr.redutor_limite_isencao IS NOT NULL AND imposto > 0 THEN
    IF p_rendimento <= pr.redutor_limite_isencao THEN
      reducao := least(imposto, pr.redutor_valor_maximo);
    ELSIF p_rendimento <= pr.redutor_limite_reducao THEN
      reducao := least(imposto, greatest(round(pr.redutor_constante - pr.redutor_fator * p_rendimento, 2), 0));
    END IF;
  END IF;
  RETURN jsonb_build_object('base', round(base,2), 'metodo', metodo, 'aliquota', f.aliquota, 'deducao', f.deducao,
                            'imposto_tabela', imposto, 'reducao_lei_15270', reducao, 'irrf', greatest(imposto - reducao, 0));
END $$;

CREATE TABLE funcionarios (
  id            bigserial PRIMARY KEY,
  empresa_id    bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  nome          text NOT NULL,
  cpf           text NOT NULL CHECK (cpf ~ '^[0-9]{11}$'),
  pis           text,
  vinculo       text NOT NULL DEFAULT 'empregado' CHECK (vinculo IN ('empregado','socio')),
  cargo         text,
  cbo           text,
  admissao      date NOT NULL,
  demissao      date,
  salario       numeric(15,2) NOT NULL CHECK (salario >= 0),
  dependentes_irrf int NOT NULL DEFAULT 0,
  ativo         boolean NOT NULL DEFAULT true,
  UNIQUE (empresa_id, cpf)
);

-- Eventos variáveis do mês (horas extras, comissões, faltas, adiantamentos...)
CREATE TABLE folha_eventos (
  id             bigserial PRIMARY KEY,
  funcionario_id bigint NOT NULL REFERENCES funcionarios(id) ON DELETE CASCADE,
  competencia    date NOT NULL,
  descricao      text NOT NULL,
  tipo           text NOT NULL CHECK (tipo IN ('provento','desconto')),
  valor          numeric(15,2) NOT NULL CHECK (valor > 0),
  incide_inss    boolean NOT NULL DEFAULT true,
  incide_irrf    boolean NOT NULL DEFAULT true,
  incide_fgts    boolean NOT NULL DEFAULT true
);

CREATE TABLE folhas (
  id            bigserial PRIMARY KEY,
  empresa_id    bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  competencia   date NOT NULL,
  situacao      text NOT NULL DEFAULT 'calculada' CHECK (situacao IN ('calculada','fechada')),
  totais        jsonb,
  lancamento_id bigint REFERENCES lancamentos(id),
  calculada_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, competencia)
);

CREATE TABLE folha_itens (
  id              bigserial PRIMARY KEY,
  folha_id        bigint NOT NULL REFERENCES folhas(id) ON DELETE CASCADE,
  funcionario_id  bigint NOT NULL REFERENCES funcionarios(id),
  dias_trabalhados int NOT NULL,
  salario_base    numeric(15,2) NOT NULL,
  proventos       numeric(15,2) NOT NULL,
  descontos_outros numeric(15,2) NOT NULL,
  base_inss       numeric(15,2) NOT NULL,
  inss            numeric(15,2) NOT NULL,
  base_irrf       numeric(15,2) NOT NULL,
  irrf            numeric(15,2) NOT NULL,
  base_fgts       numeric(15,2) NOT NULL,
  fgts            numeric(15,2) NOT NULL,
  inss_patronal   numeric(15,2) NOT NULL,
  liquido         numeric(15,2) NOT NULL,
  memoria         jsonb NOT NULL
);

CREATE FUNCTION fn_calcular_folha(p_empresa bigint, p_competencia date, p_usuario bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE e record; pr record; ini date := date_trunc('month', p_competencia)::date;
        fim date := (date_trunc('month', p_competencia) + interval '1 month - 1 day')::date;
        f record; fid bigint; old record; dias int; base numeric; prov numeric; desc_o numeric; b_inss numeric; b_irrf numeric; b_fgts numeric;
        inss numeric; irrf jsonb; fgts numeric; patr numeric; liq numeric; aliq_patronal numeric; desonerado boolean;
        t_sal numeric := 0; t_pro numeric := 0; t_inss numeric := 0; t_irrf numeric := 0; t_fgts numeric := 0; t_patr numeric := 0;
        t_liq_emp numeric := 0; t_liq_soc numeric := 0; t_prov_emp numeric := 0; t_prov_soc numeric := 0; n int := 0; parts jsonb; lid bigint;
BEGIN
  SELECT * INTO e FROM empresas WHERE id = p_empresa;
  SELECT * INTO pr FROM parametros_folha WHERE vigencia_inicio = (SELECT max(vigencia_inicio) FROM parametros_folha WHERE vigencia_inicio <= ini);
  SELECT * INTO old FROM folhas WHERE empresa_id = p_empresa AND competencia = ini;
  IF old.id IS NOT NULL THEN
    IF old.situacao = 'fechada' THEN RAISE EXCEPTION 'Folha de % está fechada', to_char(ini,'MM/YYYY'); END IF;
    IF EXISTS (SELECT 1 FROM guias WHERE origem = 'folha' AND origem_id = old.id AND situacao = 'paga') THEN
      RAISE EXCEPTION 'Há guias pagas desta folha; não é possível recalcular';
    END IF;
    IF old.lancamento_id IS NOT NULL THEN PERFORM fn_estornar_lancamento(old.lancamento_id, NULL, p_usuario); END IF;
    DELETE FROM guias WHERE origem = 'folha' AND origem_id = old.id;
    DELETE FROM folhas WHERE id = old.id;
  END IF;
  -- Simples Nacional fora do Anexo IV não recolhe CPP sobre a folha (está no DAS)
  desonerado := e.regime_tributario IN ('simples','mei') AND coalesce(e.anexo_simples,'I') <> 'IV';
  aliq_patronal := CASE WHEN desonerado THEN 0 ELSE pr.aliquota_inss_patronal + e.aliquota_rat + e.aliquota_terceiros END;

  INSERT INTO folhas (empresa_id, competencia) VALUES (p_empresa, ini) RETURNING id INTO fid;

  FOR f IN SELECT * FROM funcionarios WHERE empresa_id = p_empresa AND admissao <= fim
             AND (demissao IS NULL OR demissao >= ini) ORDER BY nome LOOP
    dias := least(coalesce(f.demissao, fim), fim) - greatest(f.admissao, ini) + 1;
    IF dias >= (fim - ini + 1) THEN dias := 30; ELSE dias := least(dias, 30); END IF;
    base := round(f.salario * dias / 30, 2);
    SELECT coalesce(sum(valor) FILTER (WHERE tipo='provento'),0), coalesce(sum(valor) FILTER (WHERE tipo='desconto'),0)
      INTO prov, desc_o FROM folha_eventos WHERE funcionario_id = f.id AND competencia = ini;
    SELECT base + coalesce(sum(CASE tipo WHEN 'provento' THEN valor ELSE -valor END) FILTER (WHERE incide_inss),0),
           base + coalesce(sum(CASE tipo WHEN 'provento' THEN valor ELSE -valor END) FILTER (WHERE incide_irrf),0),
           base + coalesce(sum(CASE tipo WHEN 'provento' THEN valor ELSE -valor END) FILTER (WHERE incide_fgts),0)
      INTO b_inss, b_irrf, b_fgts FROM folha_eventos WHERE funcionario_id = f.id AND competencia = ini;
    -- descontos que não reduzem base (ex.: adiantamento) ficam fora das bases
    b_inss := greatest(b_inss, 0); b_irrf := greatest(b_irrf, 0); b_fgts := greatest(b_fgts, 0);
    IF f.vinculo = 'socio' THEN
      inss := round(least(b_inss, fn_teto_inss(ini)) * pr.aliquota_inss_ci, 2);
      fgts := 0; b_fgts := 0;
      patr := round(b_inss * CASE WHEN desonerado THEN 0 ELSE pr.aliquota_inss_patronal END, 2);
    ELSE
      inss := fn_inss(b_inss, ini);
      fgts := round(b_fgts * pr.aliquota_fgts, 2);
      patr := round(b_inss * aliq_patronal, 2);
    END IF;
    irrf := fn_irrf(b_irrf, inss, f.dependentes_irrf, ini);
    liq := base + prov - desc_o - inss - (irrf->>'irrf')::numeric;
    INSERT INTO folha_itens (folha_id, funcionario_id, dias_trabalhados, salario_base, proventos, descontos_outros,
       base_inss, inss, base_irrf, irrf, base_fgts, fgts, inss_patronal, liquido, memoria)
    VALUES (fid, f.id, dias, base, prov, desc_o, b_inss, inss, b_irrf, (irrf->>'irrf')::numeric, b_fgts, fgts, patr, liq,
            jsonb_build_object('irrf', irrf, 'aliquota_patronal', CASE WHEN f.vinculo='socio' THEN pr.aliquota_inss_patronal ELSE aliq_patronal END,
                               'eventos', (SELECT jsonb_agg(to_jsonb(ev) - 'funcionario_id') FROM folha_eventos ev
                                            WHERE ev.funcionario_id = f.id AND ev.competencia = ini)));
    n := n + 1;
    IF f.vinculo = 'socio' THEN t_pro := t_pro + base + prov; t_liq_soc := t_liq_soc + liq;
    ELSE t_sal := t_sal + base + prov; t_liq_emp := t_liq_emp + liq; END IF;
    t_inss := t_inss + inss; t_irrf := t_irrf + (irrf->>'irrf')::numeric; t_fgts := t_fgts + fgts; t_patr := t_patr + patr;
    desc_o := desc_o; -- descontos diversos reduzem o líquido (contrapartida em salários a pagar)
  END LOOP;

  IF n = 0 THEN
    DELETE FROM folhas WHERE id = fid;
    RETURN jsonb_build_object('funcionarios', 0, 'observacao', 'Nenhum funcionário ativo na competência');
  END IF;

  -- Contabilização: despesa x obrigações. Descontos diversos já reduzem o líquido.
  parts := jsonb_build_array(
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'despesa_salarios'), 'tipo','D','valor', t_sal),
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'despesa_prolabore'), 'tipo','D','valor', t_pro),
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'despesa_inss'), 'tipo','D','valor', t_patr),
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'despesa_fgts'), 'tipo','D','valor', t_fgts),
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'salarios_pagar'), 'tipo','C','valor', t_liq_emp),
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'prolabore_pagar'), 'tipo','C','valor', t_liq_soc),
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'inss_recolher'), 'tipo','C','valor', t_inss + t_patr),
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'irrf_recolher'), 'tipo','C','valor', t_irrf),
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'fgts_recolher'), 'tipo','C','valor', t_fgts),
    jsonb_build_object('conta_id', fn_conta_config(p_empresa,'adiant_empregados'), 'tipo','C','valor',
       (t_sal + t_pro) - t_liq_emp - t_liq_soc - t_inss - t_irrf));
  lid := fn_lancar(p_empresa, fim, 'Folha de pagamento competência ' || to_char(ini,'MM/YYYY'), parts, 'folha', fid, p_usuario);
  PERFORM fn_gerar_guia(p_empresa, 'INSS', ini, fn_vencimento(ini, 20), t_inss + t_patr, fn_conta_config(p_empresa,'inss_recolher'), 'DCTFWeb', 'folha', fid);
  PERFORM fn_gerar_guia(p_empresa, 'FGTS', ini, fn_vencimento(ini, 20), t_fgts, fn_conta_config(p_empresa,'fgts_recolher'), 'FGTS Digital', 'folha', fid);
  PERFORM fn_gerar_guia(p_empresa, 'IRRF', ini, fn_vencimento(ini, 20), t_irrf, fn_conta_config(p_empresa,'irrf_recolher'), '0561', 'folha', fid);
  UPDATE folhas SET lancamento_id = lid,
         totais = jsonb_build_object('funcionarios', n, 'salarios', t_sal, 'prolabore', t_pro, 'inss_segurados', t_inss,
                    'inss_patronal', t_patr, 'irrf', t_irrf, 'fgts', t_fgts, 'liquido', t_liq_emp + t_liq_soc)
   WHERE id = fid;
  RETURN (SELECT totais || jsonb_build_object('folha_id', fid, 'lancamento_id', lid) FROM folhas WHERE id = fid);
END $$;
