-- ContábilAI · 002 · Escrita fiscal, parcelas, guias e apuração de impostos

CREATE TABLE participantes (
  id             bigserial PRIMARY KEY,
  empresa_id     bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  tipo           text NOT NULL DEFAULT 'ambos' CHECK (tipo IN ('cliente','fornecedor','ambos')),
  cpf_cnpj       text NOT NULL,
  nome           text NOT NULL,
  inscricao_estadual text,
  uf             char(2),
  municipio      text,
  email          text,
  conta_id       bigint REFERENCES plano_contas(id),  -- conta individual (opcional)
  UNIQUE (empresa_id, cpf_cnpj)
);

CREATE TABLE notas_fiscais (
  id              bigserial PRIMARY KEY,
  empresa_id      bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  tipo            text NOT NULL CHECK (tipo IN ('entrada','saida')),
  modelo          text NOT NULL DEFAULT '55',      -- 55 NF-e, 65 NFC-e, SE NFS-e
  numero          bigint NOT NULL,
  serie           text NOT NULL DEFAULT '1',
  chave           text UNIQUE CHECK (chave IS NULL OR chave ~ '^[0-9]{44}$'),
  data_emissao    date NOT NULL,
  data_entrada    date,
  participante_id bigint REFERENCES participantes(id),
  cfop            text,
  natureza_operacao text,
  valor_produtos  numeric(15,2) NOT NULL DEFAULT 0,
  valor_servicos  numeric(15,2) NOT NULL DEFAULT 0,
  valor_desconto  numeric(15,2) NOT NULL DEFAULT 0,
  valor_frete     numeric(15,2) NOT NULL DEFAULT 0,
  base_icms       numeric(15,2) NOT NULL DEFAULT 0,
  valor_icms      numeric(15,2) NOT NULL DEFAULT 0,
  valor_icms_st   numeric(15,2) NOT NULL DEFAULT 0,
  valor_ipi       numeric(15,2) NOT NULL DEFAULT 0,
  valor_pis       numeric(15,2) NOT NULL DEFAULT 0,
  valor_cofins    numeric(15,2) NOT NULL DEFAULT 0,
  valor_iss       numeric(15,2) NOT NULL DEFAULT 0,
  valor_total     numeric(15,2) NOT NULL,
  situacao        text NOT NULL DEFAULT 'normal' CHECK (situacao IN ('normal','cancelada','denegada')),
  conta_contrapartida_id bigint REFERENCES plano_contas(id), -- sobrepõe estoque/receita padrão
  lancamento_id   bigint REFERENCES lancamentos(id),
  xml             text,
  criado_em       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, tipo, modelo, serie, numero, participante_id)
);
CREATE INDEX ON notas_fiscais (empresa_id, data_emissao);

CREATE TABLE notas_itens (
  id            bigserial PRIMARY KEY,
  nota_id       bigint NOT NULL REFERENCES notas_fiscais(id) ON DELETE CASCADE,
  item          int NOT NULL,
  codigo        text,
  descricao     text NOT NULL,
  ncm           text,
  cfop          text,
  unidade       text,
  quantidade    numeric(15,4) NOT NULL DEFAULT 1,
  valor_unitario numeric(15,6) NOT NULL DEFAULT 0,
  valor_total   numeric(15,2) NOT NULL DEFAULT 0,
  cst_icms      text,
  base_icms     numeric(15,2) DEFAULT 0,
  aliquota_icms numeric(7,4) DEFAULT 0,
  valor_icms    numeric(15,2) DEFAULT 0,
  valor_ipi     numeric(15,2) DEFAULT 0,
  valor_pis     numeric(15,2) DEFAULT 0,
  valor_cofins  numeric(15,2) DEFAULT 0
);

CREATE TABLE parcelas (
  id               bigserial PRIMARY KEY,
  empresa_id       bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  tipo             text NOT NULL CHECK (tipo IN ('pagar','receber')),
  nota_id          bigint REFERENCES notas_fiscais(id) ON DELETE CASCADE,
  participante_id  bigint REFERENCES participantes(id),
  descricao        text,
  numero           text NOT NULL DEFAULT '1',
  vencimento       date NOT NULL,
  valor            numeric(15,2) NOT NULL CHECK (valor > 0),
  valor_pago       numeric(15,2) NOT NULL DEFAULT 0,
  conta_passivo_ativo_id bigint REFERENCES plano_contas(id), -- fornecedor/cliente a baixar
  situacao         text NOT NULL DEFAULT 'aberta' CHECK (situacao IN ('aberta','parcial','paga','cancelada')),
  criado_em        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON parcelas (empresa_id, situacao, vencimento);

CREATE TABLE parcelas_baixas (
  id             bigserial PRIMARY KEY,
  parcela_id     bigint NOT NULL REFERENCES parcelas(id) ON DELETE CASCADE,
  data           date NOT NULL,
  valor_principal numeric(15,2) NOT NULL,
  juros          numeric(15,2) NOT NULL DEFAULT 0,
  multa          numeric(15,2) NOT NULL DEFAULT 0,
  desconto       numeric(15,2) NOT NULL DEFAULT 0,
  valor_pago     numeric(15,2) NOT NULL,
  conta_financeira_id bigint NOT NULL REFERENCES plano_contas(id),
  lancamento_id  bigint REFERENCES lancamentos(id),
  transacao_id   bigint
);

CREATE TABLE guias (
  id               bigserial PRIMARY KEY,
  empresa_id       bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  tributo          text NOT NULL,  -- ICMS, IPI, PIS, COFINS, ISS, DAS, IRPJ, CSLL, INSS, FGTS, IRRF
  competencia      date NOT NULL,
  vencimento       date NOT NULL,
  valor            numeric(15,2) NOT NULL CHECK (valor > 0),
  codigo_receita   text,
  origem           text NOT NULL DEFAULT 'fiscal' CHECK (origem IN ('fiscal','folha','manual')),
  origem_id        bigint,
  conta_passivo_id bigint NOT NULL REFERENCES plano_contas(id),
  situacao         text NOT NULL DEFAULT 'aberta' CHECK (situacao IN ('aberta','paga','cancelada')),
  data_pagamento   date,
  juros            numeric(15,2) NOT NULL DEFAULT 0,
  multa            numeric(15,2) NOT NULL DEFAULT 0,
  valor_pago       numeric(15,2),
  conta_pagamento_id bigint REFERENCES plano_contas(id),
  lancamento_baixa_id bigint REFERENCES lancamentos(id),
  transacao_id     bigint,
  criado_em        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON guias (empresa_id, situacao, vencimento);

CREATE TABLE apuracoes (
  id           bigserial PRIMARY KEY,
  empresa_id   bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  competencia  date NOT NULL,
  tributo      text NOT NULL,
  base_calculo numeric(15,2) NOT NULL DEFAULT 0,
  debitos      numeric(15,2) NOT NULL DEFAULT 0,
  creditos     numeric(15,2) NOT NULL DEFAULT 0,
  saldo_credor_anterior numeric(15,2) NOT NULL DEFAULT 0,
  valor_devido numeric(15,2) NOT NULL DEFAULT 0,
  saldo_credor numeric(15,2) NOT NULL DEFAULT 0,
  aliquota_efetiva numeric(9,6),
  memoria      jsonb,
  lancamento_id bigint REFERENCES lancamentos(id),
  guia_id      bigint REFERENCES guias(id),
  criado_em    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, competencia, tributo)
);

-- Tabelas do Simples Nacional (LC 123/2006, redação da LC 155/2016)
CREATE TABLE tabela_simples (
  anexo        text NOT NULL,
  faixa        int NOT NULL,
  rbt12_ate    numeric(15,2) NOT NULL,
  aliquota     numeric(7,4) NOT NULL,
  deducao      numeric(15,2) NOT NULL,
  PRIMARY KEY (anexo, faixa)
);
INSERT INTO tabela_simples VALUES
 ('I',1,180000,0.04,0),('I',2,360000,0.073,5940),('I',3,720000,0.095,13860),('I',4,1800000,0.107,22500),('I',5,3600000,0.143,87300),('I',6,4800000,0.19,378000),
 ('II',1,180000,0.045,0),('II',2,360000,0.078,5940),('II',3,720000,0.10,13860),('II',4,1800000,0.112,22500),('II',5,3600000,0.147,85500),('II',6,4800000,0.30,720000),
 ('III',1,180000,0.06,0),('III',2,360000,0.112,9360),('III',3,720000,0.135,17640),('III',4,1800000,0.16,35640),('III',5,3600000,0.21,125640),('III',6,4800000,0.33,648000),
 ('IV',1,180000,0.045,0),('IV',2,360000,0.09,8100),('IV',3,720000,0.102,12420),('IV',4,1800000,0.14,39780),('IV',5,3600000,0.22,183780),('IV',6,4800000,0.33,828000),
 ('V',1,180000,0.155,0),('V',2,360000,0.18,4500),('V',3,720000,0.195,9900),('V',4,1800000,0.205,17100),('V',5,3600000,0.23,62100),('V',6,4800000,0.305,540000);

-- ---------------------------------------------------------------------------
-- Participantes e contas individuais
-- ---------------------------------------------------------------------------
CREATE FUNCTION fn_participante(p_empresa bigint, p_doc text, p_nome text, p_tipo text,
                                p_uf text DEFAULT NULL, p_ie text DEFAULT NULL, p_municipio text DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v bigint; doc text := regexp_replace(coalesce(p_doc,''), '[^0-9]', '', 'g');
BEGIN
  IF doc = '' THEN doc := 'SEM-DOC-' || md5(coalesce(p_nome,'')); END IF;
  SELECT id INTO v FROM participantes WHERE empresa_id = p_empresa AND cpf_cnpj = doc;
  IF v IS NULL THEN
    INSERT INTO participantes (empresa_id, tipo, cpf_cnpj, nome, uf, inscricao_estadual, municipio)
    VALUES (p_empresa, p_tipo, doc, p_nome, p_uf, p_ie, p_municipio) RETURNING id INTO v;
  ELSE
    UPDATE participantes SET tipo = CASE WHEN tipo <> p_tipo THEN 'ambos' ELSE tipo END WHERE id = v;
  END IF;
  RETURN v;
END $$;

-- ---------------------------------------------------------------------------
-- Contabilização de notas fiscais
-- ---------------------------------------------------------------------------
CREATE FUNCTION fn_contabilizar_nota(p_nota bigint, p_usuario bigint DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE n record; e record; parts jsonb := '[]'; conta_part bigint; contra bigint; lid bigint;
        hist text; liquido numeric; simples boolean; servico boolean;
BEGIN
  SELECT * INTO n FROM notas_fiscais WHERE id = p_nota FOR UPDATE;
  IF n IS NULL THEN RAISE EXCEPTION 'Nota % não existe', p_nota; END IF;
  IF n.lancamento_id IS NOT NULL THEN RAISE EXCEPTION 'Nota % já contabilizada (lançamento %)', n.numero, n.lancamento_id; END IF;
  IF n.situacao <> 'normal' THEN RAISE EXCEPTION 'Nota % está %, não é contabilizada', n.numero, n.situacao; END IF;
  SELECT * INTO e FROM empresas WHERE id = n.empresa_id;
  simples := e.regime_tributario IN ('simples','mei');
  servico := n.modelo = 'SE' OR n.valor_servicos > 0 AND n.valor_produtos = 0;
  hist := CASE n.tipo WHEN 'entrada' THEN 'Compra' ELSE CASE WHEN servico THEN 'Prestação de serviço' ELSE 'Venda' END END
          || ' conforme NF ' || n.numero || coalesce(' - ' || (SELECT nome FROM participantes WHERE id = n.participante_id), '');

  IF n.tipo = 'entrada' THEN
    conta_part := coalesce((SELECT conta_id FROM participantes WHERE id = n.participante_id), fn_conta_config(n.empresa_id, 'fornecedores'));
    contra := coalesce(n.conta_contrapartida_id, fn_conta_config(n.empresa_id, 'estoque'));
    liquido := n.valor_total;
    IF NOT simples AND n.valor_icms > 0 AND n.conta_contrapartida_id IS NULL THEN
      parts := parts || jsonb_build_object('conta_id', fn_conta_config(n.empresa_id,'icms_recuperar'), 'tipo','D','valor', n.valor_icms);
      liquido := liquido - n.valor_icms;
    END IF;
    IF e.regime_tributario = 'real' AND e.atividade = 'industria' AND n.valor_ipi > 0 AND n.conta_contrapartida_id IS NULL THEN
      parts := parts || jsonb_build_object('conta_id', fn_conta_config(n.empresa_id,'ipi_recuperar'), 'tipo','D','valor', n.valor_ipi);
      liquido := liquido - n.valor_ipi;
    END IF;
    parts := parts || jsonb_build_object('conta_id', contra, 'tipo','D','valor', liquido)
                   || jsonb_build_object('conta_id', conta_part, 'tipo','C','valor', n.valor_total);
  ELSE
    conta_part := coalesce((SELECT conta_id FROM participantes WHERE id = n.participante_id), fn_conta_config(n.empresa_id, 'clientes'));
    contra := coalesce(n.conta_contrapartida_id,
                fn_conta_config(n.empresa_id, CASE WHEN servico THEN 'receita_servicos'
                                                   WHEN e.atividade = 'industria' THEN 'receita_produtos'
                                                   ELSE 'receita_mercadorias' END));
    parts := parts || jsonb_build_object('conta_id', conta_part, 'tipo','D','valor', n.valor_total)
                   || jsonb_build_object('conta_id', contra, 'tipo','C','valor', n.valor_total - n.valor_ipi - n.valor_icms_st);
    IF n.valor_ipi > 0 THEN
      parts := parts || jsonb_build_object('conta_id', fn_conta_config(n.empresa_id,'ipi_recolher'), 'tipo','C','valor', n.valor_ipi);
    END IF;
    IF n.valor_icms_st > 0 THEN
      parts := parts || jsonb_build_object('conta_id', fn_conta_config(n.empresa_id,'icms_recolher'), 'tipo','C','valor', n.valor_icms_st);
    END IF;
    IF NOT simples AND n.valor_icms > 0 THEN
      parts := parts || jsonb_build_object('conta_id', fn_conta_config(n.empresa_id,'icms_vendas'), 'tipo','D','valor', n.valor_icms)
                     || jsonb_build_object('conta_id', fn_conta_config(n.empresa_id,'icms_recolher'), 'tipo','C','valor', n.valor_icms);
    END IF;
    IF NOT simples AND n.valor_iss > 0 THEN
      parts := parts || jsonb_build_object('conta_id', fn_conta_config(n.empresa_id,'iss_servicos'), 'tipo','D','valor', n.valor_iss)
                     || jsonb_build_object('conta_id', fn_conta_config(n.empresa_id,'iss_recolher'), 'tipo','C','valor', n.valor_iss);
    END IF;
  END IF;

  lid := fn_lancar(n.empresa_id, coalesce(n.data_entrada, n.data_emissao), hist, parts, 'fiscal', n.id, p_usuario);
  UPDATE notas_fiscais SET lancamento_id = lid WHERE id = n.id;

  -- Gera parcela única quando a nota não trouxe duplicatas
  IF NOT EXISTS (SELECT 1 FROM parcelas WHERE nota_id = n.id) THEN
    INSERT INTO parcelas (empresa_id, tipo, nota_id, participante_id, descricao, numero, vencimento, valor, conta_passivo_ativo_id)
    VALUES (n.empresa_id, CASE n.tipo WHEN 'entrada' THEN 'pagar' ELSE 'receber' END, n.id, n.participante_id,
            'NF ' || n.numero, '1', n.data_emissao, n.valor_total, conta_part);
  ELSE
    UPDATE parcelas SET conta_passivo_ativo_id = conta_part WHERE nota_id = n.id AND conta_passivo_ativo_id IS NULL;
  END IF;
  RETURN lid;
END $$;

-- ---------------------------------------------------------------------------
-- Baixa de parcelas (a pagar / a receber)
-- ---------------------------------------------------------------------------
CREATE FUNCTION fn_baixar_parcela(p_parcela bigint, p_data date, p_conta_financeira text,
  p_valor_pago numeric DEFAULT NULL, p_juros numeric DEFAULT 0, p_multa numeric DEFAULT 0,
  p_desconto numeric DEFAULT 0, p_usuario bigint DEFAULT NULL, p_transacao bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE pa record; fin bigint; principal numeric; pago numeric; parts jsonb; lid bigint; hist text; part_nome text;
BEGIN
  SELECT * INTO pa FROM parcelas WHERE id = p_parcela FOR UPDATE;
  IF pa IS NULL THEN RAISE EXCEPTION 'Parcela % não existe', p_parcela; END IF;
  IF pa.situacao IN ('paga','cancelada') THEN RAISE EXCEPTION 'Parcela % já está %', p_parcela, pa.situacao; END IF;
  fin := fn_conta(pa.empresa_id, p_conta_financeira);
  p_juros := coalesce(p_juros,0); p_multa := coalesce(p_multa,0); p_desconto := coalesce(p_desconto,0);
  pago := coalesce(p_valor_pago, pa.valor - pa.valor_pago + p_juros + p_multa - p_desconto);
  principal := pago - p_juros - p_multa + p_desconto;
  IF principal <= 0 THEN RAISE EXCEPTION 'Valor da baixa inválido'; END IF;
  IF principal > pa.valor - pa.valor_pago + 0.001 THEN
    RAISE EXCEPTION 'Principal baixado (%) maior que o saldo da parcela (%)', principal, pa.valor - pa.valor_pago;
  END IF;
  SELECT nome INTO part_nome FROM participantes WHERE id = pa.participante_id;
  IF pa.tipo = 'pagar' THEN
    hist := 'Pagamento ' || coalesce(pa.descricao, 'parcela') || ' parc. ' || pa.numero || coalesce(' - ' || part_nome, '');
    parts := jsonb_build_array(
      jsonb_build_object('conta_id', coalesce(pa.conta_passivo_ativo_id, fn_conta_config(pa.empresa_id,'fornecedores')), 'tipo','D','valor', principal),
      jsonb_build_object('conta_id', fn_conta_config(pa.empresa_id,'juros_pagos'), 'tipo','D','valor', p_juros + p_multa),
      jsonb_build_object('conta_id', fn_conta_config(pa.empresa_id,'descontos_obtidos'), 'tipo','C','valor', p_desconto),
      jsonb_build_object('conta_id', fin, 'tipo','C','valor', pago));
  ELSE
    hist := 'Recebimento ' || coalesce(pa.descricao, 'parcela') || ' parc. ' || pa.numero || coalesce(' - ' || part_nome, '');
    parts := jsonb_build_array(
      jsonb_build_object('conta_id', fin, 'tipo','D','valor', pago),
      jsonb_build_object('conta_id', fn_conta_config(pa.empresa_id,'descontos_concedidos'), 'tipo','D','valor', p_desconto),
      jsonb_build_object('conta_id', coalesce(pa.conta_passivo_ativo_id, fn_conta_config(pa.empresa_id,'clientes')), 'tipo','C','valor', principal),
      jsonb_build_object('conta_id', fn_conta_config(pa.empresa_id,'juros_recebidos'), 'tipo','C','valor', p_juros + p_multa));
  END IF;
  lid := fn_lancar(pa.empresa_id, p_data, hist, parts, 'parcela', pa.id, p_usuario);
  INSERT INTO parcelas_baixas (parcela_id, data, valor_principal, juros, multa, desconto, valor_pago, conta_financeira_id, lancamento_id, transacao_id)
  VALUES (pa.id, p_data, principal, p_juros, p_multa, p_desconto, pago, fin, lid, p_transacao);
  UPDATE parcelas SET valor_pago = valor_pago + principal,
         situacao = CASE WHEN valor_pago + principal >= valor THEN 'paga' ELSE 'parcial' END
   WHERE id = pa.id;
  RETURN lid;
END $$;

-- ---------------------------------------------------------------------------
-- Guias de impostos e baixa
-- ---------------------------------------------------------------------------
CREATE FUNCTION fn_vencimento(p_competencia date, p_dia int, p_meses int DEFAULT 1) RETURNS date
LANGUAGE sql IMMUTABLE AS $$
  SELECT least(make_date(extract(year FROM d)::int, extract(month FROM d)::int, 1) + (p_dia - 1),
               (date_trunc('month', d) + interval '1 month - 1 day')::date)
  FROM (SELECT (date_trunc('month', p_competencia) + make_interval(months => p_meses))::date AS d) x
$$;

CREATE FUNCTION fn_gerar_guia(p_empresa bigint, p_tributo text, p_competencia date, p_vencimento date,
  p_valor numeric, p_conta_passivo bigint, p_codigo text DEFAULT NULL, p_origem text DEFAULT 'fiscal', p_origem_id bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  IF round(p_valor,2) <= 0 THEN RETURN NULL; END IF;
  -- substitui guia ainda aberta da mesma competência/tributo/origem
  DELETE FROM guias WHERE empresa_id = p_empresa AND tributo = p_tributo AND competencia = p_competencia
     AND origem = p_origem AND situacao = 'aberta';
  INSERT INTO guias (empresa_id, tributo, competencia, vencimento, valor, codigo_receita, origem, origem_id, conta_passivo_id)
  VALUES (p_empresa, p_tributo, p_competencia, p_vencimento, round(p_valor,2), p_codigo, p_origem, p_origem_id, p_conta_passivo)
  RETURNING id INTO v;
  RETURN v;
END $$;

CREATE FUNCTION fn_baixar_guia(p_guia bigint, p_data date, p_conta_pagamento text,
  p_juros numeric DEFAULT 0, p_multa numeric DEFAULT 0, p_usuario bigint DEFAULT NULL, p_transacao bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE g record; fin bigint; lid bigint; acr numeric;
BEGIN
  SELECT * INTO g FROM guias WHERE id = p_guia FOR UPDATE;
  IF g IS NULL THEN RAISE EXCEPTION 'Guia % não existe', p_guia; END IF;
  IF g.situacao <> 'aberta' THEN RAISE EXCEPTION 'Guia % já está %', p_guia, g.situacao; END IF;
  fin := fn_conta(g.empresa_id, p_conta_pagamento);
  acr := coalesce(p_juros,0) + coalesce(p_multa,0);
  lid := fn_lancar(g.empresa_id, p_data,
           'Pagamento ' || g.tributo || ' competência ' || to_char(g.competencia, 'MM/YYYY'),
           jsonb_build_array(
             jsonb_build_object('conta_id', g.conta_passivo_id, 'tipo','D','valor', g.valor),
             jsonb_build_object('conta_id', fn_conta_config(g.empresa_id,'multas_juros_mora'), 'tipo','D','valor', acr),
             jsonb_build_object('conta_id', fin, 'tipo','C','valor', g.valor + acr)),
           'guia', g.id, p_usuario);
  UPDATE guias SET situacao = 'paga', data_pagamento = p_data, juros = coalesce(p_juros,0), multa = coalesce(p_multa,0),
         valor_pago = g.valor + acr, conta_pagamento_id = fin, lancamento_baixa_id = lid, transacao_id = p_transacao
   WHERE id = g.id;
  RETURN lid;
END $$;

-- ---------------------------------------------------------------------------
-- Apuração de impostos da competência
-- ---------------------------------------------------------------------------
CREATE FUNCTION fn_receita_bruta(p_empresa bigint, p_ini date, p_fim date, p_servicos boolean DEFAULT NULL) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(valor_total - valor_ipi - valor_icms_st), 0) FROM notas_fiscais
  WHERE empresa_id = p_empresa AND tipo = 'saida' AND situacao = 'normal'
    AND data_emissao BETWEEN p_ini AND p_fim
    AND (p_servicos IS NULL OR (p_servicos = (modelo = 'SE' OR (valor_servicos > 0 AND valor_produtos = 0))))
$$;

CREATE FUNCTION fn_apurar_impostos(p_empresa bigint, p_competencia date, p_usuario bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE e record; ini date := date_trunc('month', p_competencia)::date;
        fim date := (date_trunc('month', p_competencia) + interval '1 month - 1 day')::date;
        res jsonb := '[]'; deb numeric; cre numeric; ant numeric; devido numeric; sc numeric;
        rb numeric; rbt12 numeric; faixa record; aliq numeric; lid bigint; gid bigint; aid bigint;
        rb_merc numeric; rb_serv numeric; base_ir numeric; irpj numeric; csll numeric; tri_ini date;
        pis_aliq numeric; cof_aliq numeric; compras numeric;
BEGIN
  SELECT * INTO e FROM empresas WHERE id = p_empresa;
  IF e IS NULL THEN RAISE EXCEPTION 'Empresa % não existe', p_empresa; END IF;

  -- refaz a apuração: estorna lançamentos e remove guias abertas anteriores desta competência
  FOR aid, lid IN SELECT id, lancamento_id FROM apuracoes WHERE empresa_id = p_empresa AND competencia = ini LOOP
    IF EXISTS (SELECT 1 FROM guias g JOIN apuracoes a ON a.guia_id = g.id WHERE a.id = aid AND g.situacao = 'paga') THEN
      RAISE EXCEPTION 'Há guia paga nesta competência; estorne o pagamento antes de reapurar';
    END IF;
    IF lid IS NOT NULL THEN
      PERFORM fn_estornar_lancamento(lid, NULL, p_usuario);
    END IF;
  END LOOP;
  UPDATE apuracoes SET guia_id = NULL WHERE empresa_id = p_empresa AND competencia = ini;
  DELETE FROM guias WHERE empresa_id = p_empresa AND competencia = ini AND origem = 'fiscal' AND situacao = 'aberta';
  DELETE FROM apuracoes WHERE empresa_id = p_empresa AND competencia = ini;

  rb := fn_receita_bruta(p_empresa, ini, fim);

  IF e.regime_tributario IN ('simples','mei') THEN
    -- ---------------- Simples Nacional (DAS) ----------------
    IF e.regime_tributario = 'mei' THEN
      RETURN jsonb_build_object('regime','mei','observacao','MEI recolhe DAS-MEI em valor fixo; não há apuração proporcional.');
    END IF;
    rbt12 := fn_receita_bruta(p_empresa, (ini - interval '12 months')::date, ini - 1);
    IF rbt12 = 0 THEN rbt12 := rb * 12; END IF;  -- início de atividade (proporcionalização simplificada)
    SELECT * INTO faixa FROM tabela_simples WHERE anexo = coalesce(e.anexo_simples,'I') AND rbt12_ate >= rbt12
      ORDER BY faixa LIMIT 1;
    IF faixa IS NULL THEN RAISE EXCEPTION 'RBT12 % excede o limite do Simples Nacional', rbt12; END IF;
    aliq := CASE WHEN rbt12 = 0 THEN 0 ELSE (rbt12 * faixa.aliquota - faixa.deducao) / rbt12 END;
    devido := round(rb * aliq, 2);
    IF devido > 0 THEN
      lid := fn_lancar(p_empresa, fim, 'Simples Nacional competência ' || to_char(ini,'MM/YYYY'),
               jsonb_build_array(jsonb_build_object('conta_id', fn_conta_config(p_empresa,'simples_despesa'),'tipo','D','valor',devido),
                                 jsonb_build_object('conta_id', fn_conta_config(p_empresa,'simples_recolher'),'tipo','C','valor',devido)),
               'apuracao', NULL, p_usuario);
      gid := fn_gerar_guia(p_empresa, 'DAS', ini, fn_vencimento(ini, 20), devido, fn_conta_config(p_empresa,'simples_recolher'), 'DAS');
    END IF;
    INSERT INTO apuracoes (empresa_id, competencia, tributo, base_calculo, debitos, valor_devido, aliquota_efetiva, memoria, lancamento_id, guia_id)
    VALUES (p_empresa, ini, 'DAS', rb, devido, devido, aliq,
            jsonb_build_object('anexo', coalesce(e.anexo_simples,'I'), 'rbt12', rbt12, 'faixa', faixa.faixa,
                               'aliquota_nominal', faixa.aliquota, 'parcela_deduzir', faixa.deducao), lid, gid);
    RETURN jsonb_build_object('regime','simples','receita_bruta', rb, 'rbt12', rbt12, 'aliquota_efetiva', round(aliq,6), 'das', devido);
  END IF;

  -- ---------------- Lucro Presumido / Real ----------------
  -- ICMS (não cumulativo: débitos das saídas - créditos das entradas - saldo credor anterior)
  SELECT coalesce(sum(valor_icms) FILTER (WHERE tipo='saida'),0),
         coalesce(sum(valor_icms) FILTER (WHERE tipo='entrada' AND conta_contrapartida_id IS NULL),0)
    INTO deb, cre FROM notas_fiscais
   WHERE empresa_id = p_empresa AND situacao = 'normal' AND coalesce(data_entrada, data_emissao) BETWEEN ini AND fim;
  ant := coalesce((SELECT saldo_credor FROM apuracoes WHERE empresa_id = p_empresa AND tributo = 'ICMS'
                    AND competencia < ini ORDER BY competencia DESC LIMIT 1), 0);
  devido := greatest(deb - cre - ant, 0); sc := greatest(cre + ant - deb, 0);
  lid := NULL; gid := NULL;
  IF least(deb, cre + ant) > 0 THEN  -- compensa créditos com débitos (transferência entre contas)
    lid := fn_lancar(p_empresa, fim, 'Apuração ICMS ' || to_char(ini,'MM/YYYY') || ' - compensação de créditos',
             jsonb_build_array(jsonb_build_object('conta_id', fn_conta_config(p_empresa,'icms_recolher'),'tipo','D','valor', least(deb, cre + ant)),
                               jsonb_build_object('conta_id', fn_conta_config(p_empresa,'icms_recuperar'),'tipo','C','valor', least(deb, cre + ant))),
             'apuracao', NULL, p_usuario);
  END IF;
  gid := fn_gerar_guia(p_empresa, 'ICMS', ini, fn_vencimento(ini, e.dia_vencimento_icms), devido, fn_conta_config(p_empresa,'icms_recolher'), NULL);
  INSERT INTO apuracoes (empresa_id, competencia, tributo, debitos, creditos, saldo_credor_anterior, valor_devido, saldo_credor, lancamento_id, guia_id)
  VALUES (p_empresa, ini, 'ICMS', deb, cre, ant, devido, sc, lid, gid);
  res := res || jsonb_build_object('tributo','ICMS','debitos',deb,'creditos',cre + ant,'devido',devido,'saldo_credor',sc);

  -- IPI (industrial)
  IF e.atividade = 'industria' THEN
    SELECT coalesce(sum(valor_ipi) FILTER (WHERE tipo='saida'),0),
           coalesce(sum(valor_ipi) FILTER (WHERE tipo='entrada' AND conta_contrapartida_id IS NULL),0)
      INTO deb, cre FROM notas_fiscais
     WHERE empresa_id = p_empresa AND situacao = 'normal' AND coalesce(data_entrada, data_emissao) BETWEEN ini AND fim;
    IF e.regime_tributario <> 'real' THEN cre := 0; END IF;
    devido := greatest(deb - cre, 0); lid := NULL;
    IF least(deb, cre) > 0 THEN
      lid := fn_lancar(p_empresa, fim, 'Apuração IPI ' || to_char(ini,'MM/YYYY'),
               jsonb_build_array(jsonb_build_object('conta_id', fn_conta_config(p_empresa,'ipi_recolher'),'tipo','D','valor', least(deb,cre)),
                                 jsonb_build_object('conta_id', fn_conta_config(p_empresa,'ipi_recuperar'),'tipo','C','valor', least(deb,cre))),
               'apuracao', NULL, p_usuario);
    END IF;
    gid := fn_gerar_guia(p_empresa, 'IPI', ini, fn_vencimento(ini, 25), devido, fn_conta_config(p_empresa,'ipi_recolher'), NULL);
    INSERT INTO apuracoes (empresa_id, competencia, tributo, debitos, creditos, valor_devido, lancamento_id, guia_id)
    VALUES (p_empresa, ini, 'IPI', deb, cre, devido, lid, gid);
    res := res || jsonb_build_object('tributo','IPI','debitos',deb,'creditos',cre,'devido',devido);
  END IF;

  -- PIS e COFINS: cumulativo (presumido 0,65%/3%) ou não cumulativo (real 1,65%/7,6% com créditos sobre compras)
  IF e.regime_tributario = 'real' THEN pis_aliq := 0.0165; cof_aliq := 0.076; ELSE pis_aliq := 0.0065; cof_aliq := 0.03; END IF;
  compras := CASE WHEN e.regime_tributario = 'real' THEN
               (SELECT coalesce(sum(valor_produtos - valor_desconto),0) FROM notas_fiscais
                 WHERE empresa_id = p_empresa AND tipo = 'entrada' AND situacao = 'normal' AND conta_contrapartida_id IS NULL
                   AND coalesce(data_entrada, data_emissao) BETWEEN ini AND fim)
             ELSE 0 END;
  DECLARE t record; BEGIN
    FOR t IN SELECT * FROM (VALUES ('PIS', pis_aliq, 'pis', CASE WHEN e.regime_tributario='real' THEN '6912' ELSE '8109' END),
                                   ('COFINS', cof_aliq, 'cofins', CASE WHEN e.regime_tributario='real' THEN '5856' ELSE '2172' END)) v(trib, aliq, chave, cod) LOOP
      deb := round(rb * t.aliq, 2); cre := round(compras * t.aliq, 2);
      devido := greatest(deb - cre, 0); lid := NULL;
      IF deb > 0 THEN
        lid := fn_lancar(p_empresa, fim, 'Apuração ' || t.trib || ' ' || to_char(ini,'MM/YYYY'),
                 jsonb_build_array(
                   jsonb_build_object('conta_id', fn_conta_config(p_empresa, t.chave || '_faturamento'),'tipo','D','valor', deb),
                   jsonb_build_object('conta_id', fn_conta_config(p_empresa, t.chave || '_recolher'),'tipo','C','valor', devido),
                   jsonb_build_object('conta_id', fn_conta_config(p_empresa, t.chave || '_faturamento'),'tipo','C','valor', least(cre, deb))),
                 'apuracao', NULL, p_usuario);
      END IF;
      gid := fn_gerar_guia(p_empresa, t.trib, ini, fn_vencimento(ini, 25), devido, fn_conta_config(p_empresa, t.chave || '_recolher'), t.cod);
      INSERT INTO apuracoes (empresa_id, competencia, tributo, base_calculo, debitos, creditos, valor_devido, aliquota_efetiva, lancamento_id, guia_id)
      VALUES (p_empresa, ini, t.trib, rb, deb, cre, devido, t.aliq, lid, gid);
      res := res || jsonb_build_object('tributo', t.trib, 'base', rb, 'debitos', deb, 'creditos', cre, 'devido', devido);
    END LOOP;
  END;

  -- ISS próprio (NFS-e)
  deb := (SELECT coalesce(sum(valor_iss),0) FROM notas_fiscais WHERE empresa_id = p_empresa AND tipo='saida'
            AND situacao = 'normal' AND data_emissao BETWEEN ini AND fim);
  IF deb > 0 THEN
    gid := fn_gerar_guia(p_empresa, 'ISS', ini, fn_vencimento(ini, e.dia_vencimento_iss), deb, fn_conta_config(p_empresa,'iss_recolher'), NULL);
    INSERT INTO apuracoes (empresa_id, competencia, tributo, debitos, valor_devido, guia_id)
    VALUES (p_empresa, ini, 'ISS', deb, deb, gid);
    res := res || jsonb_build_object('tributo','ISS','devido',deb);
  END IF;

  -- IRPJ e CSLL do Lucro Presumido (trimestral: março, junho, setembro, dezembro)
  IF e.regime_tributario = 'presumido' AND extract(month FROM ini)::int % 3 = 0 THEN
    tri_ini := (ini - interval '2 months')::date;
    rb_serv := fn_receita_bruta(p_empresa, tri_ini, fim, true);
    rb_merc := fn_receita_bruta(p_empresa, tri_ini, fim, false);
    base_ir := round(rb_merc * 0.08 + rb_serv * 0.32, 2);
    irpj := round(base_ir * 0.15 + greatest(base_ir - 60000, 0) * 0.10, 2);
    csll := round((rb_merc * 0.12 + rb_serv * 0.32) * 0.09, 2);
    IF irpj + csll > 0 THEN
      lid := fn_lancar(p_empresa, fim, 'Provisão IRPJ/CSLL ' || extract(quarter FROM ini) || 'º trimestre ' || extract(year FROM ini),
               jsonb_build_array(
                 jsonb_build_object('conta_id', fn_conta_config(p_empresa,'despesa_irpj'),'tipo','D','valor', irpj),
                 jsonb_build_object('conta_id', fn_conta_config(p_empresa,'irpj_recolher'),'tipo','C','valor', irpj),
                 jsonb_build_object('conta_id', fn_conta_config(p_empresa,'despesa_csll'),'tipo','D','valor', csll),
                 jsonb_build_object('conta_id', fn_conta_config(p_empresa,'csll_recolher'),'tipo','C','valor', csll)),
               'apuracao', NULL, p_usuario);
      gid := fn_gerar_guia(p_empresa, 'IRPJ', ini, (date_trunc('month', ini) + interval '2 months - 1 day')::date, irpj, fn_conta_config(p_empresa,'irpj_recolher'), '2089');
      INSERT INTO apuracoes (empresa_id, competencia, tributo, base_calculo, debitos, valor_devido, lancamento_id, guia_id, memoria)
      VALUES (p_empresa, ini, 'IRPJ', base_ir, irpj, irpj, lid, gid, jsonb_build_object('receita_mercadorias', rb_merc, 'receita_servicos', rb_serv));
      gid := fn_gerar_guia(p_empresa, 'CSLL', ini, (date_trunc('month', ini) + interval '2 months - 1 day')::date, csll, fn_conta_config(p_empresa,'csll_recolher'), '2372');
      INSERT INTO apuracoes (empresa_id, competencia, tributo, base_calculo, debitos, valor_devido, guia_id)
      VALUES (p_empresa, ini, 'CSLL', round(rb_merc * 0.12 + rb_serv * 0.32, 2), csll, csll, gid);
      res := res || jsonb_build_object('tributo','IRPJ','base',base_ir,'devido',irpj) || jsonb_build_object('tributo','CSLL','devido',csll);
    END IF;
  END IF;

  RETURN jsonb_build_object('regime', e.regime_tributario, 'receita_bruta', rb, 'tributos', res);
END $$;
