-- ContábilAI · 004 · Assistente de IA: conversas, auditoria e papel somente leitura

CREATE TABLE ia_conversas (
  id          bigserial PRIMARY KEY,
  empresa_id  bigint REFERENCES empresas(id) ON DELETE CASCADE,
  usuario_id  bigint REFERENCES usuarios(id),
  titulo      text,
  mensagens   jsonb NOT NULL DEFAULT '[]',   -- histórico completo no formato da API (somente acréscimos)
  criado_em   timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ia_acoes (
  id           bigserial PRIMARY KEY,
  conversa_id  bigint REFERENCES ia_conversas(id) ON DELETE CASCADE,
  empresa_id   bigint REFERENCES empresas(id) ON DELETE CASCADE,
  ferramenta   text NOT NULL,
  entrada      jsonb NOT NULL,
  saida        jsonb,
  erro         text,
  escrita      boolean NOT NULL DEFAULT false,
  duracao_ms   int,
  criado_em    timestamptz NOT NULL DEFAULT now()
);

-- Papel usado pela ferramenta de consulta SQL da IA: só lê, nunca vê senhas.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'contabilai_ia_leitura') THEN
    CREATE ROLE contabilai_ia_leitura NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO contabilai_ia_leitura;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO contabilai_ia_leitura;
REVOKE SELECT ON usuarios FROM contabilai_ia_leitura;
GRANT SELECT (id, nome, email, papel, criado_em) ON usuarios TO contabilai_ia_leitura;
REVOKE SELECT ON ia_conversas FROM contabilai_ia_leitura;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO contabilai_ia_leitura;
DO $$ BEGIN
  EXECUTE format('GRANT contabilai_ia_leitura TO %I', current_user);
EXCEPTION WHEN others THEN NULL;
END $$;
