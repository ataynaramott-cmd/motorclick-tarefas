-- MotorClick • banco compartilhado do app (Leads, Vendas, Tráfego, Tarefas…)
-- Tabelas com prefixo mc_ para conviverem com outros sistemas no mesmo projeto Supabase.

-- Quem pode entrar (lista de e-mails liberados)
CREATE TABLE IF NOT EXISTS public.mc_membros (
  email text PRIMARY KEY CHECK (email = lower(email)),
  nome text,
  admin boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mc_membros ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.mc_sou_membro() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.mc_membros WHERE email = lower(coalesce(auth.jwt()->>'email','')))
$$;
CREATE OR REPLACE FUNCTION public.mc_sou_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.mc_membros WHERE email = lower(coalesce(auth.jwt()->>'email','')) AND admin)
$$;
REVOKE ALL ON FUNCTION public.mc_sou_membro(), public.mc_sou_admin() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.mc_sou_membro(), public.mc_sou_admin() TO authenticated;

DROP POLICY IF EXISTS "mc membros leem" ON public.mc_membros;
CREATE POLICY "mc membros leem" ON public.mc_membros FOR SELECT TO authenticated USING (public.mc_sou_membro());
DROP POLICY IF EXISTS "mc admin libera" ON public.mc_membros;
CREATE POLICY "mc admin libera" ON public.mc_membros FOR INSERT TO authenticated WITH CHECK (public.mc_sou_admin() AND NOT admin);
DROP POLICY IF EXISTS "mc admin remove" ON public.mc_membros;
CREATE POLICY "mc admin remove" ON public.mc_membros FOR DELETE TO authenticated
  USING (public.mc_sou_admin() AND NOT admin);

-- Todos os itens do app: um registro por lead, venda, tarefa, motivo de perda etc.
CREATE TABLE IF NOT EXISTS public.mc_registros (
  tipo text NOT NULL CHECK (tipo IN ('lead','venda','trafego','tarefa','aprovacao','meta','motivo','membro','atividade','config')),
  id text NOT NULL CHECK (char_length(id) <= 64),
  dados jsonb NOT NULL,
  apagado boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_por uuid DEFAULT auth.uid(),
  PRIMARY KEY (tipo, id)
);
ALTER TABLE public.mc_registros ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mc_registros REPLICA IDENTITY FULL;
CREATE INDEX IF NOT EXISTS mc_registros_criado_idx ON public.mc_registros (criado_em);

CREATE OR REPLACE FUNCTION public.mc_registros_touch() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.atualizado_em := now(); NEW.atualizado_por := auth.uid();
  IF TG_OP = 'UPDATE' THEN NEW.criado_em := OLD.criado_em; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mc_registros_touch ON public.mc_registros;
CREATE TRIGGER mc_registros_touch BEFORE INSERT OR UPDATE ON public.mc_registros FOR EACH ROW EXECUTE FUNCTION public.mc_registros_touch();

DROP POLICY IF EXISTS "mc equipe le" ON public.mc_registros;
CREATE POLICY "mc equipe le" ON public.mc_registros FOR SELECT TO authenticated USING (public.mc_sou_membro());
DROP POLICY IF EXISTS "mc equipe cria" ON public.mc_registros;
CREATE POLICY "mc equipe cria" ON public.mc_registros FOR INSERT TO authenticated WITH CHECK (public.mc_sou_membro());
DROP POLICY IF EXISTS "mc equipe edita" ON public.mc_registros;
CREATE POLICY "mc equipe edita" ON public.mc_registros FOR UPDATE TO authenticated USING (public.mc_sou_membro()) WITH CHECK (public.mc_sou_membro());
-- (sem DELETE: apagar = marcar apagado, o que permite recuperar)
REVOKE ALL ON public.mc_registros, public.mc_membros FROM anon;

DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.mc_registros; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Administradora inicial
INSERT INTO public.mc_membros (email, nome, admin) VALUES ('ataynaramott@gmail.com', 'Taynara', true) ON CONFLICT (email) DO NOTHING;
