-- ContábilAI · 001 · Núcleo e módulo contábil
-- Regras de negócio vivem no banco (funções PL/pgSQL), para que a interface,
-- a API e a IA usem exatamente a mesma lógica validada.

CREATE EXTENSION IF NOT EXISTS unaccent;

-- ---------------------------------------------------------------------------
-- Usuários e empresas
-- ---------------------------------------------------------------------------
CREATE TABLE usuarios (
  id           bigserial PRIMARY KEY,
  nome         text NOT NULL,
  email        text NOT NULL UNIQUE,
  senha_hash   text NOT NULL,
  papel        text NOT NULL DEFAULT 'contador' CHECK (papel IN ('admin','contador','assistente')),
  criado_em    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE empresas (
  id                  bigserial PRIMARY KEY,
  razao_social        text NOT NULL,
  nome_fantasia       text,
  cnpj                text NOT NULL UNIQUE CHECK (cnpj ~ '^[0-9]{14}$'),
  inscricao_estadual  text,
  inscricao_municipal text,
  regime_tributario   text NOT NULL DEFAULT 'simples'
                      CHECK (regime_tributario IN ('simples','presumido','real','mei')),
  anexo_simples       text CHECK (anexo_simples IN ('I','II','III','IV','V')),
  atividade           text NOT NULL DEFAULT 'comercio' CHECK (atividade IN ('comercio','industria','servicos','misto')),
  uf                  char(2),
  municipio           text,
  codigo_municipio    text,
  inicio_atividades   date,
  dia_vencimento_icms int NOT NULL DEFAULT 10,
  dia_vencimento_iss  int NOT NULL DEFAULT 10,
  aliquota_rat        numeric(5,4) NOT NULL DEFAULT 0.02,
  aliquota_terceiros  numeric(5,4) NOT NULL DEFAULT 0.058,
  criado_em           timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Plano de contas
-- ---------------------------------------------------------------------------
CREATE TABLE plano_contas (
  id                  bigserial PRIMARY KEY,
  empresa_id          bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  codigo              int NOT NULL,                 -- código reduzido
  classificacao       text NOT NULL CHECK (classificacao ~ '^[0-9]+(\.[0-9]+)*$'),
  descricao           text NOT NULL,
  tipo                char(1) NOT NULL CHECK (tipo IN ('S','A')),  -- Sintética / Analítica
  natureza            char(1) NOT NULL CHECK (natureza IN ('D','C')),
  grupo               text NOT NULL CHECK (grupo IN ('ativo','passivo','pl','receita','despesa')),
  nivel               int NOT NULL,
  codigo_referencial  text,                          -- plano referencial (ECD/ECF)
  ativa               boolean NOT NULL DEFAULT true,
  UNIQUE (empresa_id, classificacao),
  UNIQUE (empresa_id, codigo)
);
CREATE INDEX ON plano_contas (empresa_id, classificacao text_pattern_ops);

-- Contas usadas pelas rotinas automáticas (fiscal, folha, banco)
CREATE TABLE empresa_contas_config (
  empresa_id bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  chave      text NOT NULL,
  conta_id   bigint NOT NULL REFERENCES plano_contas(id),
  PRIMARY KEY (empresa_id, chave)
);

CREATE TABLE historicos_padrao (
  id         bigserial PRIMARY KEY,
  empresa_id bigint REFERENCES empresas(id) ON DELETE CASCADE,  -- null = global
  codigo     int NOT NULL,
  descricao  text NOT NULL
);
CREATE UNIQUE INDEX ON historicos_padrao (coalesce(empresa_id, 0), codigo);

-- ---------------------------------------------------------------------------
-- Lançamentos contábeis (partidas dobradas)
-- ---------------------------------------------------------------------------
CREATE TABLE lancamentos (
  id             bigserial PRIMARY KEY,
  empresa_id     bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  numero         int NOT NULL,
  data           date NOT NULL,
  historico      text NOT NULL,
  origem         text NOT NULL DEFAULT 'manual'
                 CHECK (origem IN ('manual','fiscal','parcela','guia','folha','banco','apuracao','ia','encerramento','estorno','importacao')),
  origem_id      bigint,
  estornado_por  bigint REFERENCES lancamentos(id),
  criado_por     bigint REFERENCES usuarios(id),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, numero)
);
CREATE INDEX ON lancamentos (empresa_id, data);

CREATE TABLE partidas (
  id                bigserial PRIMARY KEY,
  lancamento_id     bigint NOT NULL REFERENCES lancamentos(id) ON DELETE CASCADE,
  conta_id          bigint NOT NULL REFERENCES plano_contas(id),
  tipo              char(1) NOT NULL CHECK (tipo IN ('D','C')),
  valor             numeric(15,2) NOT NULL CHECK (valor > 0),
  historico_compl   text,
  centro_custo      text
);
CREATE INDEX ON partidas (conta_id);
CREATE INDEX ON partidas (lancamento_id);

CREATE TABLE periodos_fechados (
  empresa_id  bigint NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  competencia date NOT NULL CHECK (competencia = date_trunc('month', competencia)::date),
  fechado_em  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (empresa_id, competencia)
);

-- Bloqueio de período fechado
CREATE FUNCTION trg_lancamento_periodo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF EXISTS (SELECT 1 FROM periodos_fechados
             WHERE empresa_id = r.empresa_id AND competencia = date_trunc('month', r.data)::date) THEN
    RAISE EXCEPTION 'Período %/% está fechado para a empresa %',
      extract(month FROM r.data), extract(year FROM r.data), r.empresa_id;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.data <> NEW.data AND EXISTS (
       SELECT 1 FROM periodos_fechados
       WHERE empresa_id = OLD.empresa_id AND competencia = date_trunc('month', OLD.data)::date) THEN
    RAISE EXCEPTION 'Período de origem está fechado';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lancamento_periodo BEFORE INSERT OR UPDATE OR DELETE ON lancamentos
  FOR EACH ROW EXECUTE FUNCTION trg_lancamento_periodo();

-- Partidas: conta analítica, ativa e da mesma empresa
CREATE FUNCTION trg_partida_conta() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c record; emp bigint;
BEGIN
  SELECT empresa_id INTO emp FROM lancamentos WHERE id = NEW.lancamento_id;
  SELECT * INTO c FROM plano_contas WHERE id = NEW.conta_id;
  IF c.empresa_id <> emp THEN
    RAISE EXCEPTION 'Conta % não pertence à empresa do lançamento', c.classificacao;
  END IF;
  IF c.tipo <> 'A' THEN
    RAISE EXCEPTION 'Conta % (%) é sintética; lance apenas em contas analíticas', c.classificacao, c.descricao;
  END IF;
  IF NOT c.ativa THEN
    RAISE EXCEPTION 'Conta % está inativa', c.classificacao;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER partida_conta BEFORE INSERT OR UPDATE ON partidas
  FOR EACH ROW EXECUTE FUNCTION trg_partida_conta();

-- Partidas dobradas: débitos = créditos, verificado no fim da transação
CREATE FUNCTION trg_partidas_balanceadas() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lid bigint; d numeric; c numeric; n int;
BEGIN
  IF TG_OP = 'DELETE' THEN lid := OLD.lancamento_id; ELSE lid := NEW.lancamento_id; END IF;
  IF NOT EXISTS (SELECT 1 FROM lancamentos WHERE id = lid) THEN RETURN NULL; END IF;
  SELECT coalesce(sum(valor) FILTER (WHERE tipo='D'),0),
         coalesce(sum(valor) FILTER (WHERE tipo='C'),0), count(*)
    INTO d, c, n FROM partidas WHERE lancamento_id = lid;
  IF n < 2 THEN
    RAISE EXCEPTION 'Lançamento % precisa de ao menos uma partida a débito e uma a crédito', lid;
  END IF;
  IF d <> c THEN
    RAISE EXCEPTION 'Lançamento % não fecha: débitos % ≠ créditos %', lid, d, c;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER partidas_balanceadas AFTER INSERT OR UPDATE OR DELETE ON partidas
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_partidas_balanceadas();

-- ---------------------------------------------------------------------------
-- Funções contábeis
-- ---------------------------------------------------------------------------

-- Resolve uma conta por id, código reduzido ou classificação
CREATE FUNCTION fn_conta(p_empresa bigint, p_ref text) RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE v bigint;
BEGIN
  IF p_ref IS NULL OR btrim(p_ref) = '' THEN RAISE EXCEPTION 'Conta não informada'; END IF;
  p_ref := btrim(p_ref);
  IF p_ref ~ '^id:[0-9]+$' THEN
    SELECT id INTO v FROM plano_contas WHERE empresa_id = p_empresa AND id = substr(p_ref,4)::bigint;
  ELSIF p_ref ~ '^[0-9]+$' THEN
    SELECT id INTO v FROM plano_contas WHERE empresa_id = p_empresa AND codigo = p_ref::int;
  ELSE
    SELECT id INTO v FROM plano_contas WHERE empresa_id = p_empresa AND classificacao = p_ref;
  END IF;
  IF v IS NULL THEN RAISE EXCEPTION 'Conta "%" não encontrada no plano da empresa %', p_ref, p_empresa; END IF;
  RETURN v;
END $$;

CREATE FUNCTION fn_conta_config(p_empresa bigint, p_chave text) RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE v bigint;
BEGIN
  SELECT conta_id INTO v FROM empresa_contas_config WHERE empresa_id = p_empresa AND chave = p_chave;
  IF v IS NULL THEN RAISE EXCEPTION 'Conta padrão "%" não configurada para a empresa %', p_chave, p_empresa; END IF;
  RETURN v;
END $$;

-- Cria um lançamento. p_partidas: [{"conta": "1.1.01.001" | "5" | "id:12", "conta_id": 12, "tipo": "D", "valor": 10.5, "historico": "..."}]
CREATE FUNCTION fn_lancar(
  p_empresa bigint, p_data date, p_historico text, p_partidas jsonb,
  p_origem text DEFAULT 'manual', p_origem_id bigint DEFAULT NULL, p_usuario bigint DEFAULT NULL
) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE lid bigint; num int; p jsonb; cid bigint; v numeric;
BEGIN
  IF jsonb_typeof(p_partidas) <> 'array' OR jsonb_array_length(p_partidas) < 2 THEN
    RAISE EXCEPTION 'Informe ao menos duas partidas';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('lanc'), p_empresa::int);
  SELECT coalesce(max(numero),0)+1 INTO num FROM lancamentos WHERE empresa_id = p_empresa;
  INSERT INTO lancamentos (empresa_id, numero, data, historico, origem, origem_id, criado_por)
  VALUES (p_empresa, num, p_data, p_historico, p_origem, p_origem_id, p_usuario) RETURNING id INTO lid;
  FOR p IN SELECT * FROM jsonb_array_elements(p_partidas) LOOP
    v := round((p->>'valor')::numeric, 2);
    CONTINUE WHEN v IS NULL OR v = 0;
    IF v < 0 THEN RAISE EXCEPTION 'Valor de partida negativo: %', v; END IF;
    IF p ? 'conta_id' AND p->>'conta_id' IS NOT NULL THEN
      cid := fn_conta(p_empresa, 'id:' || (p->>'conta_id'));
    ELSE
      cid := fn_conta(p_empresa, p->>'conta');
    END IF;
    INSERT INTO partidas (lancamento_id, conta_id, tipo, valor, historico_compl, centro_custo)
    VALUES (lid, cid, upper(p->>'tipo'), v, p->>'historico', p->>'centro_custo');
  END LOOP;
  RETURN lid;
END $$;

CREATE FUNCTION fn_estornar_lancamento(p_lancamento bigint, p_data date DEFAULT NULL, p_usuario bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE l record; novo bigint; parts jsonb;
BEGIN
  SELECT * INTO l FROM lancamentos WHERE id = p_lancamento FOR UPDATE;
  IF l IS NULL THEN RAISE EXCEPTION 'Lançamento % não existe', p_lancamento; END IF;
  IF l.estornado_por IS NOT NULL THEN RAISE EXCEPTION 'Lançamento % já foi estornado', l.numero; END IF;
  SELECT jsonb_agg(jsonb_build_object('conta_id', conta_id,
           'tipo', CASE tipo WHEN 'D' THEN 'C' ELSE 'D' END, 'valor', valor, 'historico', historico_compl))
    INTO parts FROM partidas WHERE lancamento_id = p_lancamento;
  novo := fn_lancar(l.empresa_id, coalesce(p_data, l.data), 'Estorno do lançamento nº ' || l.numero || ' - ' || l.historico,
                    parts, 'estorno', l.id, p_usuario);
  UPDATE lancamentos SET estornado_por = novo WHERE id = p_lancamento;
  RETURN novo;
END $$;

-- Saldo de uma conta (analítica ou sintética) numa data, positivo = devedor
CREATE FUNCTION fn_saldo_conta(p_conta bigint, p_ate date) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(CASE p.tipo WHEN 'D' THEN p.valor ELSE -p.valor END), 0)
  FROM plano_contas c
  JOIN plano_contas a ON a.empresa_id = c.empresa_id AND a.tipo = 'A'
       AND (a.id = c.id OR a.classificacao LIKE c.classificacao || '.%')
  JOIN partidas p ON p.conta_id = a.id
  JOIN lancamentos l ON l.id = p.lancamento_id AND l.data <= p_ate
  WHERE c.id = p_conta
$$;

-- Balancete de verificação (valores com sinal: positivo = devedor)
CREATE FUNCTION fn_balancete(p_empresa bigint, p_ini date, p_fim date, p_apenas_com_movimento boolean DEFAULT true)
RETURNS TABLE (conta_id bigint, codigo int, classificacao text, descricao text, tipo char, nivel int,
               grupo text, saldo_anterior numeric, debitos numeric, creditos numeric, saldo_atual numeric)
LANGUAGE sql STABLE AS $$
  WITH mov AS (
    SELECT p.conta_id,
           sum(CASE WHEN l.data < p_ini THEN CASE p.tipo WHEN 'D' THEN p.valor ELSE -p.valor END ELSE 0 END) AS ant,
           sum(CASE WHEN l.data >= p_ini AND p.tipo = 'D' THEN p.valor ELSE 0 END) AS deb,
           sum(CASE WHEN l.data >= p_ini AND p.tipo = 'C' THEN p.valor ELSE 0 END) AS cre
    FROM partidas p JOIN lancamentos l ON l.id = p.lancamento_id
    WHERE l.empresa_id = p_empresa AND l.data <= p_fim
    GROUP BY p.conta_id
  ), agg AS (
    SELECT c.id, c.codigo, c.classificacao, c.descricao, c.tipo, c.nivel, c.grupo,
           coalesce(sum(m.ant),0) AS ant, coalesce(sum(m.deb),0) AS deb, coalesce(sum(m.cre),0) AS cre
    FROM plano_contas c
    LEFT JOIN plano_contas a ON a.empresa_id = c.empresa_id AND a.tipo = 'A'
         AND (a.id = c.id OR a.classificacao LIKE c.classificacao || '.%')
    LEFT JOIN mov m ON m.conta_id = a.id
    WHERE c.empresa_id = p_empresa
    GROUP BY c.id
  )
  SELECT id, codigo, classificacao, descricao, tipo, nivel, grupo, ant, deb, cre, ant + deb - cre
  FROM agg
  WHERE NOT p_apenas_com_movimento OR ant <> 0 OR deb <> 0 OR cre <> 0
  ORDER BY string_to_array(classificacao, '.')::int[]
$$;

-- Razão de uma conta analítica com saldo progressivo
CREATE FUNCTION fn_razao(p_empresa bigint, p_conta bigint, p_ini date, p_fim date)
RETURNS TABLE (data date, lancamento_id bigint, numero int, historico text, contrapartida text,
               debito numeric, credito numeric, saldo numeric)
LANGUAGE sql STABLE AS $$
  WITH ant AS (
    SELECT coalesce(sum(CASE p.tipo WHEN 'D' THEN p.valor ELSE -p.valor END),0) AS s
    FROM partidas p JOIN lancamentos l ON l.id = p.lancamento_id
    WHERE l.empresa_id = p_empresa AND p.conta_id = p_conta AND l.data < p_ini
  ), mov AS (
    SELECT l.data, l.id, l.numero,
           l.historico || coalesce(' - ' || p.historico_compl, '') AS historico,
           (SELECT string_agg(c2.classificacao || ' ' || c2.descricao, '; ')
              FROM partidas p2 JOIN plano_contas c2 ON c2.id = p2.conta_id
             WHERE p2.lancamento_id = l.id AND p2.tipo <> p.tipo) AS contrapartida,
           CASE p.tipo WHEN 'D' THEN p.valor ELSE 0 END AS deb,
           CASE p.tipo WHEN 'C' THEN p.valor ELSE 0 END AS cre,
           p.id AS pid
    FROM partidas p JOIN lancamentos l ON l.id = p.lancamento_id
    WHERE l.empresa_id = p_empresa AND p.conta_id = p_conta AND l.data BETWEEN p_ini AND p_fim
  )
  SELECT p_ini - 1, NULL::bigint, NULL::int, 'SALDO ANTERIOR', NULL, 0::numeric, 0::numeric, (SELECT s FROM ant)
  UNION ALL
  SELECT data, id, numero, historico, contrapartida, deb, cre,
         (SELECT s FROM ant) + sum(deb - cre) OVER (ORDER BY data, numero, pid)
  FROM mov
  ORDER BY 1, 3 NULLS FIRST
$$;

-- Movimento líquido credor (C - D) de um grupo de contas por prefixo, sem encerramento
CREATE FUNCTION fn_mov_credor(p_empresa bigint, p_prefixo text, p_ini date, p_fim date) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(CASE p.tipo WHEN 'C' THEN p.valor ELSE -p.valor END), 0)
  FROM partidas p
  JOIN lancamentos l ON l.id = p.lancamento_id
  JOIN plano_contas c ON c.id = p.conta_id
  WHERE l.empresa_id = p_empresa AND l.data BETWEEN p_ini AND p_fim AND l.origem <> 'encerramento'
    AND (c.classificacao = p_prefixo OR c.classificacao LIKE p_prefixo || '.%')
$$;

-- Demonstração do Resultado do Exercício
CREATE FUNCTION fn_dre(p_empresa bigint, p_ini date, p_fim date)
RETURNS TABLE (ordem int, descricao text, valor numeric, destaque boolean)
LANGUAGE plpgsql STABLE AS $$
DECLARE rb numeric; ded numeric; rl numeric; cst numeric; lb numeric; desp numeric; outras numeric;
        lair numeric; ir numeric; r record; i int := 50;
BEGIN
  rb   := fn_mov_credor(p_empresa, '3.1', p_ini, p_fim);
  ded  := -fn_mov_credor(p_empresa, '3.2', p_ini, p_fim);
  rl   := rb - ded;
  cst  := -fn_mov_credor(p_empresa, '4.1', p_ini, p_fim);
  lb   := rl - cst;
  desp := -fn_mov_credor(p_empresa, '4.2', p_ini, p_fim);
  outras := fn_mov_credor(p_empresa, '3.3', p_ini, p_fim);
  lair := lb - desp + outras;
  ir   := -fn_mov_credor(p_empresa, '4.3', p_ini, p_fim);
  RETURN QUERY VALUES (10, 'RECEITA OPERACIONAL BRUTA', rb, true),
                      (20, '(-) Deduções da receita bruta', -ded, false),
                      (30, 'RECEITA OPERACIONAL LÍQUIDA', rl, true),
                      (40, '(-) Custos das vendas e serviços', -cst, false),
                      (45, 'LUCRO BRUTO', lb, true);
  FOR r IN SELECT c.classificacao, c.descricao FROM plano_contas c
           WHERE c.empresa_id = p_empresa AND c.classificacao LIKE '4.2.%' AND c.nivel = 3
           ORDER BY string_to_array(c.classificacao,'.')::int[] LOOP
    i := i + 1;
    ordem := i; descricao := '(-) ' || upper(left(r.descricao, 1)) || lower(substr(r.descricao, 2));
    valor := fn_mov_credor(p_empresa, r.classificacao, p_ini, p_fim); destaque := false;
    IF valor <> 0 THEN RETURN NEXT; END IF;
  END LOOP;
  RETURN QUERY VALUES (80, '(+) Outras receitas', outras, false),
                      (85, 'RESULTADO ANTES DO IRPJ E CSLL', lair, true),
                      (90, '(-) Provisão para IRPJ e CSLL', -ir, false),
                      (99, 'RESULTADO LÍQUIDO DO EXERCÍCIO', lair - ir, true);
END $$;

-- Balanço patrimonial em uma data
CREATE FUNCTION fn_balanco(p_empresa bigint, p_data date)
RETURNS TABLE (classificacao text, descricao text, nivel int, grupo text, valor numeric)
LANGUAGE plpgsql STABLE AS $$
DECLARE res numeric;
BEGIN
  -- Resultado ainda não encerrado (receitas - despesas) entra no PL
  res := (SELECT coalesce(sum(-b.saldo_atual),0) FROM fn_balancete(p_empresa, p_data, p_data, true) b
          WHERE b.grupo IN ('receita','despesa') AND b.tipo = 'A');
  RETURN QUERY
    SELECT b.classificacao, b.descricao, b.nivel, b.grupo,
           CASE WHEN b.grupo = 'ativo' THEN b.saldo_atual
                WHEN b.classificacao IN ('2','2.3') THEN -b.saldo_atual + res
                ELSE -b.saldo_atual END
    FROM fn_balancete(p_empresa, p_data, p_data, false) b
    WHERE b.grupo IN ('ativo','passivo','pl') AND b.nivel <= 3
      AND (b.saldo_atual <> 0 OR b.nivel <= 2)
    UNION ALL
    SELECT '2.3.99', 'RESULTADO DO EXERCÍCIO (NÃO ENCERRADO)', 3, 'pl', res WHERE res <> 0
    ORDER BY 1;
END $$;

-- Encerramento do exercício: zera contas de resultado contra Lucros/Prejuízos acumulados
CREATE FUNCTION fn_encerrar_exercicio(p_empresa bigint, p_ano int, p_usuario bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE fim date := make_date(p_ano, 12, 31); parts jsonb; res numeric; lid bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM lancamentos WHERE empresa_id = p_empresa AND origem = 'encerramento'
             AND extract(year FROM data) = p_ano AND estornado_por IS NULL) THEN
    RAISE EXCEPTION 'Exercício % já encerrado', p_ano;
  END IF;
  SELECT jsonb_agg(jsonb_build_object('conta_id', b.conta_id,
           'tipo', CASE WHEN b.saldo_atual > 0 THEN 'C' ELSE 'D' END, 'valor', abs(b.saldo_atual))),
         coalesce(sum(-b.saldo_atual),0)
    INTO parts, res
  FROM fn_balancete(p_empresa, fim, fim, true) b
  WHERE b.grupo IN ('receita','despesa') AND b.tipo = 'A' AND b.saldo_atual <> 0;
  IF parts IS NULL THEN RAISE EXCEPTION 'Não há saldo em contas de resultado em %', p_ano; END IF;
  IF res > 0 THEN
    parts := parts || jsonb_build_array(jsonb_build_object('conta_id', fn_conta_config(p_empresa,'lucros_acumulados'), 'tipo','C','valor', res));
  ELSIF res < 0 THEN
    parts := parts || jsonb_build_array(jsonb_build_object('conta_id', fn_conta_config(p_empresa,'prejuizos_acumulados'), 'tipo','D','valor', -res));
  END IF;
  lid := fn_lancar(p_empresa, fim, 'Encerramento do exercício de ' || p_ano, parts, 'encerramento', NULL, p_usuario);
  RETURN lid;
END $$;

-- ---------------------------------------------------------------------------
-- Plano de contas padrão
-- ---------------------------------------------------------------------------
CREATE FUNCTION fn_add_conta(p_empresa bigint, p_class text, p_desc text, p_tipo char DEFAULT NULL,
                             p_natureza char DEFAULT NULL, p_ref text DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE niv int := array_length(string_to_array(p_class,'.'),1); g text; nat char; cod int; v bigint;
        pai text;
BEGIN
  g := CASE WHEN p_class LIKE '1%' THEN 'ativo'
            WHEN p_class LIKE '2.3%' THEN 'pl'
            WHEN p_class LIKE '2%' THEN 'passivo'
            WHEN p_class LIKE '3%' THEN 'receita'
            ELSE 'despesa' END;
  nat := coalesce(p_natureza, CASE WHEN g IN ('ativo','despesa') THEN 'D' ELSE 'C' END);
  IF niv > 1 THEN
    pai := array_to_string((string_to_array(p_class,'.'))[1:niv-1], '.');
    IF NOT EXISTS (SELECT 1 FROM plano_contas WHERE empresa_id = p_empresa AND classificacao = pai AND tipo = 'S') THEN
      RAISE EXCEPTION 'Conta superior % não existe ou não é sintética', pai;
    END IF;
  END IF;
  SELECT coalesce(max(codigo),0)+1 INTO cod FROM plano_contas WHERE empresa_id = p_empresa;
  INSERT INTO plano_contas (empresa_id, codigo, classificacao, descricao, tipo, natureza, grupo, nivel, codigo_referencial)
  VALUES (p_empresa, cod, p_class, upper(p_desc), coalesce(p_tipo, CASE WHEN niv >= 4 THEN 'A' ELSE 'S' END), nat, g, niv, p_ref)
  RETURNING id INTO v;
  RETURN v;
END $$;

-- Próxima classificação livre dentro de uma conta sintética (ex.: novo banco em 1.1.01)
CREATE FUNCTION fn_proxima_classificacao(p_empresa bigint, p_pai text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT p_pai || '.' || lpad((coalesce(max(split_part(substr(classificacao, length(p_pai)+2), '.', 1)::int), 0) + 1)::text, 3, '0')
  FROM plano_contas WHERE empresa_id = p_empresa AND classificacao LIKE p_pai || '.%'
    AND array_length(string_to_array(classificacao,'.'),1) = array_length(string_to_array(p_pai,'.'),1) + 1
$$;

CREATE FUNCTION fn_criar_plano_padrao(p_empresa bigint) RETURNS int LANGUAGE plpgsql AS $$
DECLARE r record; n int := 0; cid bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM plano_contas WHERE empresa_id = p_empresa) THEN
    RAISE EXCEPTION 'A empresa % já possui plano de contas', p_empresa;
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('1','ATIVO',NULL,NULL,NULL),
    ('1.1','ATIVO CIRCULANTE',NULL,NULL,NULL),
    ('1.1.01','DISPONÍVEL',NULL,NULL,NULL),
    ('1.1.01.001','Caixa geral','caixa',NULL,'1.01.01.01.00'),
    ('1.1.01.002','Bancos conta movimento','banco_padrao',NULL,'1.01.01.02.00'),
    ('1.1.01.050','Aplicações financeiras de liquidez imediata',NULL,NULL,'1.01.01.03.00'),
    ('1.1.02','CLIENTES',NULL,NULL,NULL),
    ('1.1.02.001','Clientes diversos','clientes',NULL,'1.01.02.01.00'),
    ('1.1.03','TRIBUTOS A RECUPERAR',NULL,NULL,NULL),
    ('1.1.03.001','ICMS a recuperar','icms_recuperar',NULL,'1.01.02.08.00'),
    ('1.1.03.002','IPI a recuperar','ipi_recuperar',NULL,'1.01.02.08.00'),
    ('1.1.03.003','PIS a recuperar','pis_recuperar',NULL,'1.01.02.08.00'),
    ('1.1.03.004','COFINS a recuperar','cofins_recuperar',NULL,'1.01.02.08.00'),
    ('1.1.03.005','IRRF a compensar','irrf_compensar',NULL,'1.01.02.08.00'),
    ('1.1.04','ESTOQUES',NULL,NULL,NULL),
    ('1.1.04.001','Mercadorias para revenda','estoque',NULL,'1.01.03.01.00'),
    ('1.1.05','OUTROS CRÉDITOS',NULL,NULL,NULL),
    ('1.1.05.001','Adiantamentos a fornecedores','adiant_fornecedores',NULL,'1.01.02.05.00'),
    ('1.1.05.002','Adiantamentos a empregados','adiant_empregados',NULL,'1.01.02.05.00'),
    ('1.1.05.003','Despesas antecipadas',NULL,NULL,'1.01.04.00.00'),
    ('1.2','ATIVO NÃO CIRCULANTE',NULL,NULL,NULL),
    ('1.2.01','REALIZÁVEL A LONGO PRAZO',NULL,NULL,NULL),
    ('1.2.01.001','Depósitos judiciais',NULL,NULL,'1.02.01.00.00'),
    ('1.2.02','INVESTIMENTOS',NULL,NULL,NULL),
    ('1.2.02.001','Participações societárias',NULL,NULL,'1.02.02.00.00'),
    ('1.2.03','IMOBILIZADO',NULL,NULL,NULL),
    ('1.2.03.001','Móveis e utensílios',NULL,NULL,'1.02.03.01.00'),
    ('1.2.03.002','Máquinas e equipamentos',NULL,NULL,'1.02.03.01.00'),
    ('1.2.03.003','Veículos',NULL,NULL,'1.02.03.01.00'),
    ('1.2.03.004','Computadores e periféricos',NULL,NULL,'1.02.03.01.00'),
    ('1.2.03.005','Imóveis',NULL,NULL,'1.02.03.01.00'),
    ('1.2.03.090','(-) Depreciação acumulada','depreciacao_acumulada','C','1.02.03.02.00'),
    ('1.2.04','INTANGÍVEL',NULL,NULL,NULL),
    ('1.2.04.001','Softwares',NULL,NULL,'1.02.04.01.00'),
    ('1.2.04.090','(-) Amortização acumulada',NULL,'C','1.02.04.02.00'),
    ('2','PASSIVO',NULL,NULL,NULL),
    ('2.1','PASSIVO CIRCULANTE',NULL,NULL,NULL),
    ('2.1.01','FORNECEDORES',NULL,NULL,NULL),
    ('2.1.01.001','Fornecedores diversos','fornecedores',NULL,'2.01.01.03.00'),
    ('2.1.02','OBRIGAÇÕES TRABALHISTAS',NULL,NULL,NULL),
    ('2.1.02.001','Salários a pagar','salarios_pagar',NULL,'2.01.01.02.00'),
    ('2.1.02.002','Pró-labore a pagar','prolabore_pagar',NULL,'2.01.01.02.00'),
    ('2.1.02.003','Férias a pagar','ferias_pagar',NULL,'2.01.01.02.00'),
    ('2.1.02.004','13º salário a pagar','decimo_pagar',NULL,'2.01.01.02.00'),
    ('2.1.03','ENCARGOS SOCIAIS',NULL,NULL,NULL),
    ('2.1.03.001','INSS a recolher','inss_recolher',NULL,'2.01.01.02.00'),
    ('2.1.03.002','FGTS a recolher','fgts_recolher',NULL,'2.01.01.02.00'),
    ('2.1.03.003','IRRF sobre salários a recolher','irrf_recolher',NULL,'2.01.01.04.00'),
    ('2.1.04','OBRIGAÇÕES TRIBUTÁRIAS',NULL,NULL,NULL),
    ('2.1.04.001','ICMS a recolher','icms_recolher',NULL,'2.01.01.04.00'),
    ('2.1.04.002','IPI a recolher','ipi_recolher',NULL,'2.01.01.04.00'),
    ('2.1.04.003','PIS a recolher','pis_recolher',NULL,'2.01.01.04.00'),
    ('2.1.04.004','COFINS a recolher','cofins_recolher',NULL,'2.01.01.04.00'),
    ('2.1.04.005','ISS a recolher','iss_recolher',NULL,'2.01.01.04.00'),
    ('2.1.04.006','Simples Nacional a recolher','simples_recolher',NULL,'2.01.01.04.00'),
    ('2.1.04.007','IRPJ a recolher','irpj_recolher',NULL,'2.01.01.04.00'),
    ('2.1.04.008','CSLL a recolher','csll_recolher',NULL,'2.01.01.04.00'),
    ('2.1.04.009','IRRF de terceiros a recolher',NULL,NULL,'2.01.01.04.00'),
    ('2.1.05','EMPRÉSTIMOS E FINANCIAMENTOS',NULL,NULL,NULL),
    ('2.1.05.001','Empréstimos bancários',NULL,NULL,'2.01.01.05.00'),
    ('2.1.06','OUTRAS OBRIGAÇÕES',NULL,NULL,NULL),
    ('2.1.06.001','Contas a pagar diversas','contas_pagar',NULL,'2.01.01.09.00'),
    ('2.1.06.002','Lucros a distribuir','lucros_distribuir',NULL,'2.01.01.09.00'),
    ('2.2','PASSIVO NÃO CIRCULANTE',NULL,NULL,NULL),
    ('2.2.01','EMPRÉSTIMOS A LONGO PRAZO',NULL,NULL,NULL),
    ('2.2.01.001','Financiamentos a longo prazo',NULL,NULL,'2.02.01.00.00'),
    ('2.3','PATRIMÔNIO LÍQUIDO',NULL,NULL,NULL),
    ('2.3.01','CAPITAL SOCIAL',NULL,NULL,NULL),
    ('2.3.01.001','Capital subscrito','capital',NULL,'2.03.01.01.00'),
    ('2.3.01.002','(-) Capital a integralizar',NULL,'D','2.03.01.02.00'),
    ('2.3.02','RESERVAS',NULL,NULL,NULL),
    ('2.3.02.001','Reservas de lucros',NULL,NULL,'2.03.04.00.00'),
    ('2.3.03','LUCROS OU PREJUÍZOS ACUMULADOS',NULL,NULL,NULL),
    ('2.3.03.001','Lucros acumulados','lucros_acumulados',NULL,'2.03.05.00.00'),
    ('2.3.03.002','Prejuízos acumulados','prejuizos_acumulados','D','2.03.05.00.00'),
    ('3','RECEITAS',NULL,NULL,NULL),
    ('3.1','RECEITA BRUTA',NULL,NULL,NULL),
    ('3.1.01','VENDAS E SERVIÇOS',NULL,NULL,NULL),
    ('3.1.01.001','Venda de mercadorias','receita_mercadorias',NULL,'3.01.01.01.01'),
    ('3.1.01.002','Prestação de serviços','receita_servicos',NULL,'3.01.01.01.02'),
    ('3.1.01.003','Venda de produtos fabricados','receita_produtos',NULL,'3.01.01.01.01'),
    ('3.2','DEDUÇÕES DA RECEITA BRUTA',NULL,'D',NULL),
    ('3.2.01','DEDUÇÕES',NULL,'D',NULL),
    ('3.2.01.001','Devoluções de vendas','devolucoes_vendas','D','3.01.01.03.01'),
    ('3.2.01.002','ICMS sobre vendas','icms_vendas','D','3.01.01.05.01'),
    ('3.2.01.003','PIS sobre faturamento','pis_faturamento','D','3.01.01.05.01'),
    ('3.2.01.004','COFINS sobre faturamento','cofins_faturamento','D','3.01.01.05.01'),
    ('3.2.01.005','ISS sobre serviços','iss_servicos','D','3.01.01.05.01'),
    ('3.2.01.006','Simples Nacional','simples_despesa','D','3.01.01.05.01'),
    ('3.2.01.007','IPI sobre vendas','ipi_vendas','D','3.01.01.05.01'),
    ('3.3','OUTRAS RECEITAS',NULL,NULL,NULL),
    ('3.3.01','RECEITAS FINANCEIRAS E DIVERSAS',NULL,NULL,NULL),
    ('3.3.01.001','Rendimentos de aplicações financeiras','receitas_financeiras',NULL,'3.01.01.09.01'),
    ('3.3.01.002','Descontos obtidos','descontos_obtidos',NULL,'3.01.01.09.01'),
    ('3.3.01.003','Juros recebidos','juros_recebidos',NULL,'3.01.01.09.01'),
    ('4','CUSTOS E DESPESAS',NULL,NULL,NULL),
    ('4.1','CUSTOS',NULL,NULL,NULL),
    ('4.1.01','CUSTO DAS VENDAS',NULL,NULL,NULL),
    ('4.1.01.001','Custo das mercadorias vendidas','cmv',NULL,'3.01.01.03.01'),
    ('4.1.01.002','Custo dos serviços prestados','csp',NULL,'3.01.01.03.01'),
    ('4.2','DESPESAS OPERACIONAIS',NULL,NULL,NULL),
    ('4.2.01','DESPESAS COM PESSOAL',NULL,NULL,NULL),
    ('4.2.01.001','Salários e ordenados','despesa_salarios',NULL,'3.01.01.07.01'),
    ('4.2.01.002','Pró-labore','despesa_prolabore',NULL,'3.01.01.07.01'),
    ('4.2.01.003','INSS patronal','despesa_inss',NULL,'3.01.01.07.01'),
    ('4.2.01.004','FGTS','despesa_fgts',NULL,'3.01.01.07.01'),
    ('4.2.01.005','Férias',NULL,NULL,'3.01.01.07.01'),
    ('4.2.01.006','13º salário',NULL,NULL,'3.01.01.07.01'),
    ('4.2.01.007','Vale-transporte',NULL,NULL,'3.01.01.07.01'),
    ('4.2.01.008','Benefícios a empregados',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02','DESPESAS ADMINISTRATIVAS',NULL,NULL,NULL),
    ('4.2.02.001','Aluguéis',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02.002','Energia elétrica',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02.003','Água e esgoto',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02.004','Telefone e internet',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02.005','Material de escritório',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02.006','Honorários contábeis',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02.007','Serviços de terceiros','servicos_terceiros',NULL,'3.01.01.07.01'),
    ('4.2.02.008','Depreciação e amortização','despesa_depreciacao',NULL,'3.01.01.07.01'),
    ('4.2.02.009','Manutenção e reparos',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02.010','Combustíveis e lubrificantes',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02.011','Softwares e assinaturas',NULL,NULL,'3.01.01.07.01'),
    ('4.2.02.012','Despesas diversas','despesas_diversas',NULL,'3.01.01.07.01'),
    ('4.2.03','DESPESAS TRIBUTÁRIAS',NULL,NULL,NULL),
    ('4.2.03.001','Impostos e taxas diversas',NULL,NULL,'3.01.01.07.01'),
    ('4.2.03.002','Multas fiscais',NULL,NULL,'3.01.01.07.01'),
    ('4.2.04','DESPESAS FINANCEIRAS',NULL,NULL,NULL),
    ('4.2.04.001','Juros pagos','juros_pagos',NULL,'3.01.01.07.02'),
    ('4.2.04.002','Tarifas bancárias','tarifas_bancarias',NULL,'3.01.01.07.02'),
    ('4.2.04.003','Descontos concedidos','descontos_concedidos',NULL,'3.01.01.07.02'),
    ('4.2.04.004','IOF',NULL,NULL,'3.01.01.07.02'),
    ('4.2.04.005','Multas e juros de mora','multas_juros_mora',NULL,'3.01.01.07.02'),
    ('4.3','PROVISÃO PARA IRPJ E CSLL',NULL,NULL,NULL),
    ('4.3.01','TRIBUTOS SOBRE O LUCRO',NULL,NULL,NULL),
    ('4.3.01.001','IRPJ','despesa_irpj',NULL,'3.02.01.01.01'),
    ('4.3.01.002','CSLL','despesa_csll',NULL,'3.02.01.01.01')
  ) AS t(classe, descr, chave, nat, ref) LOOP
    cid := fn_add_conta(p_empresa, r.classe, r.descr, NULL, r.nat::char, r.ref);
    IF r.chave IS NOT NULL THEN
      INSERT INTO empresa_contas_config VALUES (p_empresa, r.chave, cid);
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- Históricos padrão globais (no estilo dos sistemas contábeis tradicionais)
INSERT INTO historicos_padrao (empresa_id, codigo, descricao) VALUES
  (NULL, 1, 'Valor referente a venda de mercadorias conforme NF'),
  (NULL, 2, 'Valor referente a compra de mercadorias conforme NF'),
  (NULL, 3, 'Pagamento de duplicata'),
  (NULL, 4, 'Recebimento de duplicata'),
  (NULL, 5, 'Pagamento de imposto'),
  (NULL, 6, 'Folha de pagamento da competência'),
  (NULL, 7, 'Tarifa bancária'),
  (NULL, 8, 'Rendimento de aplicação financeira'),
  (NULL, 135, 'Valor conforme extrato bancário');
